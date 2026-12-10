import * as journal from './store.js';
import {deliver} from './delivery.js';
import {noiseNodes} from './dsp/nodes.js';
import {inboundPorts, inboundKey, makeInboundSource} from './inbound-source.js';

const origin = 'http://127.0.0.1:47832';
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const roomName = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
const capturePolicy = 'meeting-two-sided-v1';
const idle = () => ({capturePolicy,phase:'idle', tabId:null, room:null, elapsed:0, mic:false});
const stopStream = stream => stream?.getTracks().forEach(t => { t.onended = null; t.stop(); });
const hasToken = t => typeof t === 'string' && t.length > 0;
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; }
class Notice extends Error {}

// A stop must not wait for pending graph or relay setup. Dispose resources even if
// they resolve after the engine has already acknowledged cancellation.
function interruptible(work, signal, dispose = () => {}, ms = 0) {
  return new Promise((ok, no) => {
    let cancelled = false, timer;
    const clean = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); };
    const abort = () => { cancelled = true; clean(); no(new Notice('Capture cancelled.')); };
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, {once:true});
    if (ms && !cancelled) timer = setTimeout(() => { cancelled = true; clean(); no(new Notice('Browser audio did not start. Try recording again.')); }, ms);
    Promise.resolve(work).then(value => { clean(); if (cancelled) dispose(value); else ok(value); }, e => { clean(); no(e); });
  });
}
function releaseFilters(filters) {
  for (const n of Object.values(filters || {})) { n.port.postMessage('close'); n.disconnect(); }
}

// Defaults are the real platform. Tests replace media, transport, locks and the
// journal independently; none of those dependencies are accepted over messaging.
export function createEngine({runtime, db = journal, filters = noiseNodes, locks = navigator.locks,
  media = navigator.mediaDevices,
  ports = inboundPorts(runtime), inboundSource = makeInboundSource,
  Context = AudioContext, Recorder = MediaRecorder, request = fetch, schedule = setTimeout}) {
  let live = null, last = idle(), token = '', opened, lease, refreshing, recovering;
  let deliveries = Promise.resolve(), retryTimer = null, retryDelay = 5000;
  function retryLater() {
    if (retryTimer != null) return;
    retryTimer = schedule(() => { retryTimer = null; void requestRecovery(); }, retryDelay);
    retryDelay = Math.min(60000, retryDelay * 2);
  }
  const changed = () => { void runtime.sendMessage({type:'crisp:engine-changed'}).catch(() => {}); };
  const open = () => opened ||= db.openDB().catch(e => { opened = null; throw e; });
  const serial = fn => { const task = deliveries.then(fn); deliveries = task.catch(() => {}); return task; };
  const elapsed = l => l.finalElapsed ?? (l.t0 == null ? 0 : Math.max(0, Math.floor(l.ctx.currentTime - l.t0)));
  const status = () => live ? {capturePolicy,phase:live.phase, tabId:live.tabId, room:live.room, elapsed:elapsed(live), mic:!!live.mic,
    ...(live.mode === 'meet-inbound' ? {mode:live.mode,remoteSources:live.remoteSources,hadRemote:!!live.hadRemote,hadMic:!!live.hadMic} : {})} : {...last};
  // The legacy, explicit controller shares the journal. Never inspect/finalize its
  // writing rows while it owns the capture lock. Share one lease inside this doc.
  async function lock() {
    if (!lease) {
      const available = deferred(), release = deferred();
      lease = {users:0, available:available.promise, release};
      void locks.request('crisp-controller', {ifAvailable:true}, async handle => {
        available.resolve(!!handle); if (handle) await release.promise;
      }).catch(() => available.resolve(false));
    }
    const item = lease; item.users++;
    const unlock = () => { if (--item.users === 0) { lease = null; item.release.resolve(); } };
    if (!await item.available) { unlock(); throw new Notice('Another Crisp recorder is open.'); }
    return unlock;
  }
  async function refresh() {
    refreshing ||= runtime.sendMessage({type:'crisp:engine-refresh'}).then(r => {
      if (hasToken(r?.token)) { token = r.token; return true; } return false;
    }).catch(() => false).finally(() => { refreshing = null; });
    return refreshing;
  }
  async function api(path, method, data, json = false) {
    const send = () => request(origin + path, {method, headers:{Authorization:'Bearer ' + token,
      'Content-Type':json ? 'application/json' : 'audio/webm'}, body:json ? JSON.stringify(data) : data,
      credentials:'omit', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(15000)});
    let r;
    try { r = await send(); } catch {
      const connected = await refresh();
      // Creation is not idempotent on a lost response. Retry only chunk/finish.
      if (!connected || path === '/sessions') throw new Notice('Local helper unavailable.');
      r = await send();
    }
    if (r.status === 401 && await refresh()) r = await send();
    if (!r.ok) throw new Notice('Local helper returned HTTP ' + r.status + '.');
    return r;
  }
  const upload = s => deliver(s, {firstChunk:db.firstChunk, ack:db.ack, removeSession:db.removeSession, api});
  function streamUploads(l) {
    if (l.flushing || l.phase !== 'recording' || Date.now() < (l.retryAt || 0)) return;
    l.flushing = true;
    // Snapshot the state: an in-flight drain of a writing row is never allowed to finish it.
    const writing = {...l.session, state:'writing'};
    void serial(() => upload(writing)).catch(() => { l.retryAt = Date.now() + 5000; }).finally(() => { l.flushing = false; });
  }
  function fault(l) {
    if (live !== l) return;
    l.partial = true; void stop(l);
  }
  function encoder(l, track, stream) {
    const r = new Recorder(stream, {mimeType:'audio/webm;codecs=opus', audioBitsPerSecond:64000});
    const stopped = deferred(), item = {r, stopped, started:false};
    r.addEventListener('stop', () => {
      stopped.resolve();
      if (l.phase === 'recording') fault(l);
    }, {once:true});
    r.ondataavailable = ({data}) => {
      if (l.sealed || !data.size) return;
      l.writes = l.writes.then(async () => {
        if (l.writeFailed) return;
        try { await db.append(l.session, track, data); streamUploads(l); }
        catch { l.writeFailed = true; fault(l); }
      });
    };
    r.onerror = () => fault(l);
    return item;
  }
  function closeMicWindow(l) {
    if (l.micStart == null || l.t0 == null) return;
    const end = Math.max(l.micStart, Number((l.ctx.currentTime - l.t0).toFixed(3)));
    if (end > l.micStart) l.micWindows.push([l.micStart, end]);
    l.micStart = null;
  }
  function muteMic(l) {
    if (!l || !l.mic) return status();
    closeMicWindow(l);
    l.mic = false;
    try { l.micNode?.disconnect(); } catch {}
    l.micNode = null;
    stopStream(l.micStream); l.micStream = null;
    changed();
    return status();
  }
  function cleanup(l) {
    l.inboundSource?.close(); l.inboundSource = null;
    try { l.micNode?.disconnect(); } catch {}
    l.micNode = null;
    stopStream(l.micStream); l.micStream = null;
    releaseFilters(l.filters); l.filters = null;
    l.silent?.stop(); l.silent = null;
    for (const dest of l.outputs || []) stopStream(dest.stream);
    if (l.ctx && l.ctx.state !== 'closed') void l.ctx.close().catch(() => {});
  }
  function complete(l, outcome, detail) {
    last = {capturePolicy,phase:'idle', tabId:l.tabId, room:l.room, elapsed:elapsed(l), mic:false,
      hadAudio:!!(l.hadRemote || l.hadMic), outcome, detail};
    l.link?.release(); live = null; l.unlock?.(); changed(); return {...last};
  }
  async function finalize(l, failure) {
    l.phase = 'stopping'; l.link?.close(); closeMicWindow(l); l.mic = false; l.finalElapsed = elapsed(l); changed();
    // `inactive` is NOT a stop-event acknowledgement: dataavailable may still
    // be queued after an encoder error or a natural stream end.
    for (const {r, started} of l.recs) {
      if (started && r.state !== 'inactive') { try { r.stop(); } catch { l.partial = true; } }
    }
    // An encoder that crashes without sending stop must not leave the UI stuck
    // (or a microphone open). Only salvage committed prefix, never claim success.
    let deadline;
    try {
      const stopped = await Promise.race([
        Promise.all(l.recs.filter(item => item.started).map(item => item.stopped.promise)).then(() => true),
        new Promise(ok => { deadline = setTimeout(() => ok(false), 5000); }),
      ]);
      if (!stopped) l.partial = true;
    } finally { clearTimeout(deadline); }
    l.sealed = true; cleanup(l); // End capture before waiting for disk/HTTP, even when the helper is down.
    await l.writes;
    if (!l.session) return complete(l, 'error', failure || 'Could not start recording.');
    try {
      // append() increments in-memory counts before the atomic IDB commit. On
      // write failure, finalize ONLY the counts we read back from disk. Commit
      // ready BEFORE waiting behind any stalled upload of a previous slice.
      const row = (await db.sessions()).find(s => s.id === l.session.id);
      if (!row?.counts.remote) {
        if (row && !l.recs.some(item => item.started)) await db.removeSession(row.id);
        return complete(l, 'error', failure || 'No remote audio was committed.');
      }
      row.partial = !!(l.partial || l.writeFailed || failure || !row.counts.me);
      row.micWindows = l.micWindows ? l.micWindows.slice() : [];
      row.elapsed = l.finalElapsed; row.state = 'ready'; await db.putSession(row);
      try { await serial(() => upload(row)); }
      catch { retryLater(); return complete(l, 'pending', l.failure ? 'Meet audio relay lost. Incomplete audio is in the local outbox.' : 'Audio is in the local outbox. Helper delivery pending.'); }
      const noSources = !l.hadRemote && !l.hadMic;
      return complete(l, 'saved', l.failure ? 'Meet audio relay lost. Recovered audio saved (incomplete recording).' : row.partial ? 'Recovered audio saved (incomplete recording).' : noSources ? 'Saved, but no mic or remote audio was active.' : 'Recording saved to this Mac.');
    } catch { return complete(l, 'error', 'Could not finalize the local journal. Recover the committed prefix.'); }
  }
  function stop(l) {
    if (l.phase === 'starting') {
      l.phase = 'stopping'; l.link?.close(); l.abort.abort(); changed();
      return l.startDone;
    }
    if (l.phase === 'stopping') return l.stopDone || l.startDone;
    return l.stopDone = finalize(l);
  }
  async function start(l, m) {
    let stage = 'Could not open the local audio journal.';
    const guard = () => { if (l.abort.signal.aborted) throw new Notice('Capture cancelled.'); };
    try {
      l.link = ports.begin(m, {onPCM:samples=>l.inboundSource?.push(samples),
        onState:count=>{ l.remoteSources=count; if (count > 0) l.hadRemote = true; if (!count) l.inboundSource?.clear(); if (l.phase==='recording') changed(); },
        onFault:detail=>{ l.failure=detail; fault(l); }});
      l.unlock = await lock(); guard();
      if (!await interruptible(l.link.ready,l.abort.signal)) throw new Notice('Meet audio relay unavailable.');
      guard();
      if (m.includeMic === true) {
        stage = 'Could not open microphone. Allow mic access in Recorder settings or turn Mic off.';
        if (!media?.getUserMedia) throw new Notice(stage);
        const audio = {echoCancellation:true, noiseSuppression:false, autoGainControl:true};
        if (typeof m.deviceId === 'string' && m.deviceId) audio.deviceId = {exact:m.deviceId};
        try {
          l.micStream = await interruptible(media.getUserMedia({audio, video:false}), l.abort.signal, stopStream, 10000);
        } catch (e) {
          throw e instanceof Notice ? e : new Notice(stage);
        }
        guard();
        const bindMicTrack = (stream) => {
          const [track] = stream?.getAudioTracks?.() || stream?.getTracks?.() || [];
          if (!track) return;
          track.onended = () => {
            if (live !== l || l.phase !== 'recording' || !l.mic) return;
            // Attempt automatic default-mic recovery on mid-call Bluetooth/device switch.
            const nowMs = Date.now();
            if (l.reopeningMic || (l.lastMicReopen && nowMs - l.lastMicReopen < 2000)) { muteMic(l); return; }
            l.reopeningMic = true; l.lastMicReopen = nowMs;
            const reopenAudio = {echoCancellation:true, noiseSuppression:false, autoGainControl:true};
            void interruptible(media.getUserMedia({audio:reopenAudio, video:false}), l.abort.signal, stopStream, 8000)
              .then(nextStream => {
                if (live !== l || l.phase !== 'recording' || l.sealed || !l.mic || !l.ctx || !l.filters?.me) { stopStream(nextStream); return; }
                try { l.micNode?.disconnect(); } catch {}
                stopStream(l.micStream);
                l.micStream = nextStream;
                l.micNode = l.ctx.createMediaStreamSource(nextStream);
                l.micNode.connect(l.filters.me);
                bindMicTrack(nextStream);
              })
              .catch(() => { if (live === l && l.phase === 'recording' && !l.sealed) muteMic(l); })
              .finally(() => { l.reopeningMic = false; });
          };
        };
        bindMicTrack(l.micStream);
      }
      stage = 'Could not start browser audio or the noise filter.';
      l.ctx = new Context({sampleRate:48000, latencyHint:'interactive'});
      await interruptible(l.ctx.resume(), l.abort.signal, undefined, 8000); guard();
      l.filters = await interruptible(filters(l.ctx, () => fault(l), m.noiseBackend || 'werman'), l.abort.signal, releaseFilters); guard();
      l.inboundSource = await interruptible(inboundSource(l.ctx,runtime,()=>fault(l)),l.abort.signal,source=>source.close()); guard();
      l.inboundSource.node.connect(l.filters.remote);
      const me = l.ctx.createMediaStreamDestination(), other = l.ctx.createMediaStreamDestination();
      l.outputs = [me, other]; l.filters.remote.connect(other);
      if (l.micStream) {
        l.micNode = l.ctx.createMediaStreamSource(l.micStream);
        l.micNode.connect(l.filters.me);
        l.filters.me.connect(me);
        l.mic = true; l.hadMic = true;
      }
      l.silent = l.ctx.createConstantSource(); l.silent.offset.value = 0;
      l.silent.connect(me); l.silent.connect(other); l.silent.start();
      guard();
      stage = 'Could not open the local audio journal.'; await open(); guard();
      stage = 'Local helper unavailable. Start the Crisp helper and try again.';
      const rawTitle = typeof m.meetingTitle === 'string' ? m.meetingTitle.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 120) : '';
      const title = rawTitle || ('Meet ' + m.room + ' ' + new Date().toISOString());
      const {id} = await (await api('/sessions', 'POST', {title}, true)).json();
      if (typeof id !== 'string' || !uuid.test(id)) throw new Notice('Invalid local helper response.');
      guard(); stage = 'Could not commit the local audio journal.';
      l.session = {id, title, tabId:l.tabId, room:l.room, state:'writing', counts:{me:0,remote:0}, micWindows:[]};
      await db.putSession(l.session); guard();
      stage = 'Could not start both audio encoders.';
      l.recs = [encoder(l, 'me', me.stream), encoder(l, 'remote', other.stream)];
      l.t0 = l.ctx.currentTime;
      if (l.mic) l.micStart = 0;
      for (const item of l.recs) { item.r.start(2000); item.started = true; }
      l.phase = 'recording'; changed(); return status();
    } catch (e) { return l.stopDone = finalize(l, l.failure || (e instanceof Notice ? e.message : stage)); }
  }
  async function recover() {
    const unlock = await lock();
    try {
      return await serial(async () => {
        await open(); let pending = false, saved = false, incomplete = false, checkedPairing = false;
        let pendingRow, savedRow, incompleteRow;
        for (const s of await db.sessions()) {
          if (s.id === live?.session?.id) continue;
          try {
            if (!s.counts.remote) { incomplete = true; incompleteRow = s; continue; }
            if (s.state !== 'ready') { s.state = 'ready'; s.partial = true; s.micWindows = []; await db.putSession(s); }
            // Avoid waking or starting the helper merely because Chrome started.
            if (!token && !checkedPairing) { checkedPairing = true; await refresh(); }
            if (!token) { pending = true; pendingRow = s; continue; }
            await upload(s); saved = true; savedRow = s;
          } catch { pending = true; pendingRow = s; }
        }
        if (pending) retryLater(); else retryDelay = 5000;
        if (!live && (saved || pending || incomplete)) {
          const row = pendingRow || incompleteRow || savedRow;
          const bound = Number.isSafeInteger(row.tabId) && row.tabId >= 0 && roomName.test(row.room);
          last = {...idle(), ...(bound ? {tabId:row.tabId, room:row.room, elapsed:row.elapsed || 0} : {}), outcome:pending ? 'pending' : incomplete ? 'error' : 'saved',
            detail:pending ? 'Local outbox delivery pending.' : incomplete ? 'A recording with no remote prefix was retained.' : row.partial ? 'Recovered audio saved (incomplete recording).' : 'Local outbox delivered.'}; changed();
        }
        return status();
      });
    } finally { unlock(); }
  }
  function requestRecovery() {
    return recovering ||= recover().catch(() => {
      retryLater(); return {...status(), outcome:'pending', detail:'Local outbox unavailable.'};
    }).finally(() => { recovering = null; });
  }
  return async m => {
    if (m.op === 'status') return status();
    if (m.op === 'recover') {
      if (hasToken(m.token)) token = m.token;
      return requestRecovery();
    }
    if (m.op === 'start') {
      if (live) return status();
      if (!Number.isInteger(m.tabId) || m.tabId < 0 || !roomName.test(m.room) || !hasToken(m.token) ||
          m.capturePolicy !== capturePolicy || typeof m.includeMic !== 'boolean' || m.mode !== 'meet-inbound' || !inboundKey(m.streamId))
        return {...idle(), outcome:'error', detail:'Missing or invalid capture authorization.'};
      token = m.token;
      const l = live = {phase:'starting', mode:m.mode, remoteSources:null, hadRemote:false, hadMic:false, mic:false, micStart:null, micWindows:[], room:m.room, tabId:m.tabId, recs:[], writes:Promise.resolve(), abort:new AbortController()};
      changed(); return l.startDone = start(l, m);
    }
    if (live && m.tabId === live.tabId && m.room === live.room) {
      if (m.op === 'mic-off') return muteMic(live);
      if (m.op === 'stop') return stop(live);
    }
    return status();
  };
}

export function registerEngine(runtime, handle) {
  const workerURL = runtime.getURL('worker.js');
  runtime.onMessage.addListener((m, s, reply) => {
    if (m?.type !== 'crisp:engine' || s?.id !== runtime.id || s.tab != null || s.documentId != null ||
        (s.url != null && s.url !== workerURL) || !['start','status','stop','mic-off','recover'].includes(m.op)) return;
    handle(m).then(reply, () => reply({...idle(), outcome:'error', detail:'Local audio engine unavailable.'}));
    return true;
  });
}
// A normal extension tab can navigate to the same static file. Do not register
// there, and never rely on the URL alone: the worker independently verifies
// the sending documentId against the current OFFSCREEN_DOCUMENT context.
export function registerOffscreenEngine(platform, url, build = createEngine) {
  const runtime = platform?.runtime;
  if (!runtime || 'tabs' in platform || url !== runtime.getURL('background-recorder.html')) return;
  // Install synchronously, including on cold start. A preconnected port waits
  // unarmed: neither PCM nor metadata is admitted until the verified worker start.
  const ports = inboundPorts(runtime);
  runtime.onConnect?.addListener(ports.connect);
  let engine, verified;
  registerEngine(runtime, async m => {
    verified ||= runtime.sendMessage({type:'crisp:engine-verify'}).then(r => r?.offscreen === true).catch(() => false);
    if (!await verified) { verified = null; throw Error('Not the offscreen recorder'); }
    engine ||= build({runtime,ports}); return engine(m);
  });
}
registerOffscreenEngine(globalThis.chrome, globalThis.location?.href);
