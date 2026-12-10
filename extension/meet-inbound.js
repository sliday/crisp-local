// Static MAIN-world document_start script, after the install-specific public key.
// Meeting-media boundary: receiver PCM only. No tab mix, local device or sender tap.
// A sender's track is PRE-encoder: a live/enabled mic can contain speech that
// the service mutes downstream. DOM labels, active encodings and RTP packet
// counts are not sample-level evidence that the remote side heard a block.
// Do not add a mic fallback, even when there are no receivers. Without a trusted
// post-mute source we deliberately omit self audio, including unmuted speech.
// No audio or RTC receiver access on installation. No public page command event.
(() => {
  'use strict';
  const origin = 'https://meet.google.com', api = '__crispMeetInboundV1';
  if (window !== window.top || location.origin !== origin || Object.hasOwn(window, api)) return;
  const atStart = document.readyState === 'loading' && !document.head && !document.body && document.scripts.length === 0;
  const roomHere = () => /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/.exec(location.pathname)?.[1];
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const failure = error => ({ok:false, error});
  const now = Date.now.bind(Date), clock = performance.now.bind(performance);
  const authority = Object.getOwnPropertyDescriptor(window, '__crispMeetAuthorityV1');
  const jwk = authority?.value, subtle = globalThis.crypto?.subtle;
  // Pin the bytes and verifier before the application runs. A late programmatic
  // injection may never bless a page-supplied key or claim to know existing PCs.
  const validKey = atStart && authority && !authority.configurable && !authority.writable &&
    Object.isFrozen(jwk) && jwk?.kty === 'EC' && jwk.crv === 'P-256' && !('d' in jwk) &&
    /^[A-Za-z0-9_-]{43}$/.test(jwk.x) && /^[A-Za-z0-9_-]{43}$/.test(jwk.y);
  const verificationKey = validKey && subtle ? subtle.importKey('jwk',
    {kty:'EC', crv:'P-256', x:jwk.x, y:jwk.y}, {name:'ECDSA',namedCurve:'P-256'}, false, ['verify']).catch(() => null) : null;
  const verify = subtle?.verify.bind(subtle), decoder = atob.bind(window);
  const encoder = new TextEncoder(), encode = encoder.encode.bind(encoder);
  const used = new Map(), alreadyUsed = used.has.bind(used), mark = used.set.bind(used);
  const prune = used.forEach.bind(used), forget = used.delete.bind(used);
  const replace = Function.call.bind(String.prototype.replace), charCode = Function.call.bind(String.prototype.charCodeAt);
  const Bytes = Uint8Array;
  const Channel = window.MessageChannel, post = window.postMessage.bind(window);
  const Native = window.RTCPeerConnection, AC = window.AudioContext, Stream = window.MediaStream;
  const TrackProcessor = window.MediaStreamTrackProcessor;
  const getReceivers = Native?.prototype?.getReceivers, getTransceivers = Native?.prototype?.getTransceivers;
  const batch = 4096, maxInFlight = 4, maxSources = 64;
  const registered = new Map(); // WeakRef -> room at construction; no idle Meet PC ownership
  let session = null, pending = null, installed = false, navigated = false;

  function safe(f) { try { f(); } catch { /* release all other owned resources */ } }
  function send(s, msg, transfers = []) { s.port.postMessage(msg, transfers); }
  function finish(s, error) {
    if (session !== s) return;
    session = null;
    clearInterval(s.timer); clearTimeout(s.deadline); clearInterval(s.mixTimer);
    if (error) safe(() => send(s,{type:'error',error}));
    s.port.onmessage = s.port.onmessageerror = null;
    safe(() => s.port.close());
    for (const [ref,fn] of s.watched) { const pc = ref.deref(); if (pc) unwatch(pc,fn); }
    s.watched.clear();
    for (const [track, v] of s.sources) detach(track,v);
    s.sources.clear();
    if (s.tap) { s.tap.onaudioprocess = null; safe(() => s.tap.disconnect()); }
    if (s.ctx) { s.ctx.onstatechange = null; safe(() => { void s.ctx.close().catch(() => {}); }); }
  }
  function unwatch(pc,fn) {
    for (const type of ['track','connectionstatechange','signalingstatechange']) pc.removeEventListener(type,fn);
  }
  function detach(track,v) {
    track.removeEventListener('ended',v.change);
    if (v.reader) { const r = v.reader; v.reader = null; v.closed = true; safe(() => { void r.cancel().catch(() => {}); }); }
    if (v.node) safe(() => v.node.disconnect());
  }
  function copyAudioFrameMono48k(frame) {
    const n = frame.numberOfFrames, ch = frame.numberOfChannels, sr = frame.sampleRate;
    if (!Number.isInteger(n) || n < 1 || !Number.isInteger(ch) || ch < 1 || !Number.isFinite(sr) || sr < 8000 || sr > 192000) return null;
    let mono;
    try {
      mono = new Float32Array(n);
      frame.copyTo(mono, {planeIndex:0, format:'f32-planar'});
      if (ch > 1) {
        const tmp = new Float32Array(n);
        for (let c = 1; c < ch; c++) {
          frame.copyTo(tmp, {planeIndex:c, format:'f32-planar'});
          for (let i = 0; i < n; i++) mono[i] += tmp[i];
        }
        const inv = 1 / ch;
        for (let i = 0; i < n; i++) mono[i] *= inv;
      }
    } catch {
      const interleaved = new Float32Array(n * ch);
      frame.copyTo(interleaved, {planeIndex:0, format:'f32'});
      mono = new Float32Array(n);
      const inv = 1 / ch;
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let c = 0; c < ch; c++) sum += interleaved[i * ch + c];
        mono[i] = sum * inv;
      }
    }
    if (sr === 48000) return mono;
    const outLen = Math.max(1, Math.round(n * 48000 / sr));
    const resampled = new Float32Array(outLen);
    const ratio = n / outLen;
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio, idx = Math.min(n - 1, Math.floor(pos)), frac = pos - idx;
      const a = mono[idx], b = mono[Math.min(n - 1, idx + 1)];
      resampled[i] = a + (b - a) * frac;
    }
    return resampled;
  }
  function pushTrackSamples(v, chunk) {
    v.chunks.push(chunk); v.buffered += chunk.length; v.lastFrameAt = clock();
    // Cap per-track backlog (~0.5s) to prevent unbounded drift if a track bursts.
    const cap = batch * 6;
    while (v.buffered > cap && v.chunks.length > 1) { const drop = v.chunks.shift(); v.buffered -= drop.length; }
  }
  function takeTrackSamples(v, count, dst) {
    let pos = 0;
    while (pos < count && v.chunks.length) {
      const head = v.chunks[0], need = count - pos;
      if (head.length <= need) {
        for (let i = 0; i < head.length; i++) dst[pos + i] += head[i];
        pos += head.length; v.buffered -= head.length; v.chunks.shift();
      } else {
        for (let i = 0; i < need; i++) dst[pos + i] += head[i];
        v.chunks[0] = head.subarray(need); v.buffered -= need; pos += need;
      }
    }
  }
  function flushDirectMix(s) {
    if (!s.running || s !== session || !s.reported) return;
    if (roomHere() !== s.room) return finish(s,'room-changed');
    for (;;) {
      let maxBuf = 0, readyActive = 0, waitingActive = 0;
      const t = clock();
      for (const v of s.sources.values()) {
        if (v.buffered > maxBuf) maxBuf = v.buffered;
        const active = t - v.lastFrameAt < 120;
        if (active) { if (v.buffered >= batch) readyActive++; else waitingActive++; }
      }
      if (maxBuf < batch) break;
      // If another active track is within 1 frame of completing, wait briefly unless backlog >= 2*batch.
      if (waitingActive > 0 && readyActive > 0 && maxBuf < batch + 480) break;
      if (s.unacked.length >= maxInFlight) return finish(s,'relay-overrun');
      const mixed = new Float32Array(batch);
      for (const v of s.sources.values()) if (v.buffered > 0) takeTrackSamples(v, batch, mixed);
      for (let i = 0; i < batch; i++) {
        if (mixed[i] > 1) mixed[i] = 1; else if (mixed[i] < -1) mixed[i] = -1;
      }
      s.lastPCM = clock(); s.unacked.push(s.lastPCM);
      send(s,{type:'pcm',samples:mixed},[mixed.buffer]);
    }
  }
  function attachDirectTrack(s, track) {
    const change = () => synchronize(s);
    const proc = new TrackProcessor({track});
    const reader = proc.readable.getReader();
    const v = {reader, change, chunks:[], buffered:0, lastFrameAt:0, closed:false};
    s.sources.set(track, v);
    track.addEventListener('ended', change);
    void (async () => {
      try {
        for (;;) {
          const {value:frame, done} = await reader.read();
          if (done || !frame) break;
          try {
            if (v.closed || !s.running || s !== session) break;
            if (roomHere() !== s.room) { finish(s,'room-changed'); break; }
            const mono = copyAudioFrameMono48k(frame);
            if (!mono) { finish(s,'invalid-pcm'); break; }
            pushTrackSamples(v, mono);
            flushDirectMix(s);
          } finally { safe(() => frame.close()); }
        }
      } catch { if (!v.closed && s === session && s.running) synchronize(s); }
    })();
  }
  function register(pc) {
    // Prune without reading any track, even when idle for repeated Meet calls.
    for (const ref of registered.keys()) if (!ref.deref()) { registered.delete(ref); session?.watched.delete(ref); }
    registered.set(new WeakRef(pc),roomHere());
    if (session?.running) synchronize(session);
  }
  function synchronize(s) {
    if (!s.running || s !== session) return;
    if (roomHere() !== s.room) return finish(s,'room-changed');
    try {
      const wanted = new Set();
      for (const [ref,pcRoom] of registered) {
        const pc = ref.deref();
        if (!pc || pc.connectionState === 'closed' || pc.signalingState === 'closed') {
          registered.delete(ref);
          if (pc && s.watched.has(ref)) unwatch(pc,s.watched.get(ref));
          s.watched.delete(ref);
          continue;
        }
        // A retained connection from an earlier SPA route might carry another
        // call. Don't read it, silently omit it or infer a new room from DOM.
        if (pcRoom !== s.room) return finish(s,'ambiguous-room');
        if (!s.watched.has(ref)) {
          const change = () => synchronize(s);
          s.watched.set(ref,change);
          for (const type of ['track','connectionstatechange','signalingstatechange']) pc.addEventListener(type,change);
        }
        // Never trust event.track or page media elements. Where available, omit
        // receivers on unnegotiated, inactive, stopped or send-only m-lines.
        const receiving = getTransceivers && new Set(getTransceivers.call(pc)
          .filter(t => t.currentDirection === 'recvonly' || t.currentDirection === 'sendrecv').map(t => t.receiver));
        for (const receiver of getReceivers.call(pc)) {
          const track = receiver.track;
          if ((!receiving || receiving.has(receiver)) && track?.kind === 'audio' && track.readyState === 'live') wanted.add(track);
        }
      }
      if (wanted.size > maxSources) return finish(s,'too-many-sources');
      for (const [track,v] of s.sources) if (!wanted.has(track)) { detach(track,v); s.sources.delete(track); }
      for (const track of wanted) if (!s.sources.has(track)) {
        if (s.directMode) {
          attachDirectTrack(s, track);
        } else {
          // One non-owning stream per track: createMediaStreamSource selects just
          // one audio track, even when its input contains multiple audio tracks.
          const node = s.ctx.createMediaStreamSource(new Stream([track]));
          const change = () => synchronize(s);
          s.sources.set(track,{node,change}); track.addEventListener('ended',change); node.connect(s.tap);
        }
      }
      if (s.reported !== s.sources.size) {
        if (!s.reported && s.sources.size) { s.lastPCM = clock(); s.lastAudioTime = null; }
        s.reported = s.sources.size;
        // Receiver identity is not proof of exclusive tab playback: page Web
        // Audio, detached/closed-shadow media, other frames and custom sinks
        // can coexist. This observer never authorizes switching the tab output.
        send(s,{type:'sources',count:s.reported,takeoverEligible:false});
      }
    } catch { finish(s,'receiver-unavailable'); }
  }
  // Proxy forwards native static members/prototypes, Reflect.construct preserves
  // subclass new.target, native branding, methods and instanceof. No PC methods
  // or per-track playback state are replaced. Existing closed-over constructor
  // references cannot be intercepted, hence the fail-closed early check.
  if (atStart && verificationKey && typeof Native === 'function' && getReceivers && typeof WeakRef === 'function') {
    try {
      const Wrapped = new Proxy(Native,{construct(target,args,newTarget) {
        const pc = Reflect.construct(target,args,newTarget); register(pc); return pc;
      }});
      for (const name of ['RTCPeerConnection','webkitRTCPeerConnection']) {
        const d = Object.getOwnPropertyDescriptor(window,name);
        if (d?.value === Native) Object.defineProperty(window,name,{...d,value:Wrapped});
      }
      const ctor = Object.getOwnPropertyDescriptor(Native.prototype,'constructor');
      if (ctor?.value === Native && ctor.configurable) Object.defineProperty(Native.prototype,'constructor',{...ctor,value:Wrapped});
      installed = window.RTCPeerConnection === Wrapped;
    } catch { /* cannot guarantee coverage; refuse recording */ }
  }

  async function activate(s) {
    if (s !== session || s.activating) return;
    s.activating = true;
    try {
      // Prefer Chromium's native MediaStreamTrackProcessor directly on each remote
      // RTCRtpReceiver.track: bypasses Chromium's WebAudio crbug.com/933677 silent
      // remote-track bug, avoids AudioContext suspend on hardware device switches,
      // and eliminates ScriptProcessorNode deprecation warnings.
      if (typeof TrackProcessor === 'function') {
        s.directMode = true;
        clearTimeout(s.deadline);
        s.running = true;
        s.lastPCM = clock();
        // Keep remote timeline aligned during remote mute/DTX and flush short tail bursts (<batch).
        s.mixTimer = setInterval(() => {
          if (!s.running || s !== session || !s.reported) return;
          if (roomHere() !== s.room) return finish(s,'room-changed');
          flushDirectMix(s);
          const t = clock();
          if (t - s.lastPCM >= 150 && s.unacked.length < maxInFlight) {
            let hasStaleTail = false;
            for (const v of s.sources.values()) {
              if (v.buffered > 0 && t - v.lastFrameAt >= 100) { hasStaleTail = true; break; }
            }
            if (hasStaleTail) {
              const mixed = new Float32Array(batch);
              for (const v of s.sources.values()) if (v.buffered > 0) takeTrackSamples(v, batch, mixed);
              for (let i = 0; i < batch; i++) {
                if (mixed[i] > 1) mixed[i] = 1; else if (mixed[i] < -1) mixed[i] = -1;
              }
              s.lastPCM = t; s.unacked.push(t);
              send(s,{type:'pcm',samples:mixed},[mixed.buffer]);
              return;
            }
          }
          if (t - s.lastPCM >= 250 && s.unacked.length === 0) {
            const silence = new Float32Array(batch);
            s.lastPCM = t; s.unacked.push(t);
            send(s,{type:'pcm',samples:silence},[silence.buffer]);
          }
        }, 85);
        synchronize(s);
        return;
      }
      const ctx = s.ctx = new AC({sampleRate:48000,sinkId:{type:'none'}});
      if (ctx.sampleRate !== 48000) return finish(s,'sample-rate');
      const tap = s.tap = ctx.createScriptProcessor(batch,1,1);
      tap.onaudioprocess = event => {
        if (!s.running || s !== session || !s.reported) return;
        if (roomHere() !== s.room) return finish(s,'room-changed');
        // Fail rather than writing a silent hole while claiming full capture.
        if (s.unacked.length >= maxInFlight) return finish(s,'relay-overrun');
        try {
          // A running audio clock can skip callbacks while the host main thread
          // is starved. Do not silently pass a gross timeline gap as continuous
          // audio. This catches multi-block loss, not every possible DSP xrun.
          const time = event.playbackTime;
          if (Number.isFinite(time)) {
            if (s.lastAudioTime !== null && time - s.lastAudioTime > 4*batch/48000) return finish(s,'audio-gap');
            s.lastAudioTime = time;
          }
          const input = event.inputBuffer;
          if (input.length !== batch || input.numberOfChannels !== 1 || input.sampleRate !== 48000) return finish(s,'invalid-pcm');
          const samples = new Float32Array(input.getChannelData(0)); // standalone transferable, never detach browser memory
          s.lastPCM = clock(); s.unacked.push(s.lastPCM); send(s,{type:'pcm',samples},[samples.buffer]);
        } catch { finish(s,'pcm-unavailable'); }
      };
      tap.connect(ctx.destination);
      if (ctx.state !== 'running') await ctx.resume();
      if (s !== session) return;
      if (ctx.state !== 'running') return finish(s,'audio-suspended');
      clearTimeout(s.deadline); s.running = true;
      ctx.onstatechange = () => { if (ctx.state !== 'running') finish(s,'audio-suspended'); };
      synchronize(s);
    } catch { finish(s,'audio-unavailable'); }
  }
  function bind(nonce,room) {
    const {port1,port2} = new Channel();
    const s = session = {nonce,room,port:port1,sources:new Map(),watched:new Map(), reported:null,
      running:false,activating:false,unacked:[],lastPong:clock(),awaitingPong:false};
    try {
      port1.onmessage = ({data}) => {
        if (s !== session) return;
        if (roomHere() !== room) return finish(s,'room-changed');
        if (data?.type === 'closed' || data?.type === 'stop') return finish(s);
        if (data?.type === 'ready' && !s.activating) { s.lastPong = clock(); void activate(s); }
        if (data?.type === 'ack' && s.unacked.length) s.unacked.shift();
        if (data?.type === 'pong' && s.awaitingPong) { s.lastPong = clock(); s.awaitingPong = false; }
      };
      port1.onmessageerror = () => finish(s,'relay-unavailable');
      port1.addEventListener('close',() => finish(s));
      s.deadline = setTimeout(() => finish(s,'relay-not-ready'),10000);
      s.timer = setInterval(() => {
        if (roomHere() !== room) return finish(s,'room-changed');
        if (!s.activating) return;
        const t = clock();
        if (t-s.lastPong >= 5000 || t-s.unacked[0] >= 5000) return finish(s,'relay-timeout');
        if (s.running && s.reported && t-s.lastPCM >= 5000) return finish(s,'audio-stalled');
        try { s.awaitingPong = true; send(s,{type:'ping'}); synchronize(s); }
        catch { finish(s,'relay-unavailable'); }
      },1000);
      post({type:'crisp:inbound-port',nonce,room},origin,[port2]);
      return {ok:true,count:0,phase:'awaiting-relay'};
    } catch { safe(() => port2.close()); finish(s); return failure('handoff-failed'); }
  }
  async function start(nonce,room,proof) {
    if (!atStart || navigated) return failure('observer-late');
    if (!verificationKey) return failure('authority-unavailable');
    if (!installed) return failure('observer-unavailable');
    if (typeof nonce !== 'string' || !uuid.test(nonce) || !room || roomHere() !== room) return failure('invalid-binding');
    if (session || pending) return failure('already-starting-or-active');
    const expires = proof?.expires, signature = proof?.signature;
    if (!Number.isSafeInteger(expires) || expires <= now() || expires > now()+30000 ||
        typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature) || alreadyUsed(nonce)) return failure('invalid-proof');
    const attempt = pending = {nonce};
    try {
      const key = await verificationKey;
      const raw = decoder(replace(replace(signature,/-/g,'+'),/_/g,'/')+'==');
      const bytes = new Bytes(64);
      if (raw.length !== bytes.length) return failure('invalid-proof');
      for (let i=0; i<bytes.length; i++) bytes[i] = charCode(raw,i);
      if (!key || !await verify({name:'ECDSA',hash:'SHA-256'},key,bytes,encode(`crisp-inbound-v1:${room}:${nonce}:${expires}`))) return failure('invalid-proof');
      if (pending !== attempt || navigated || roomHere() !== room || expires <= now()) return failure('cancelled');
      prune((v,k) => { if (v <= now()) forget(k); });
      if (used.size >= 256 || alreadyUsed(nonce)) return failure('invalid-proof');
      mark(nonce,expires);
      return bind(nonce,room);
    } catch { return failure('invalid-proof'); }
    finally { if (pending === attempt) pending = null; }
  }
  function stop(nonce) {
    if (pending?.nonce === nonce && pending) pending = null;
    if (session && session.nonce !== nonce) return failure('wrong-session');
    if (session) finish(session);
    return {ok:true,count:0,phase:'stopped'};
  }
  window.navigation?.addEventListener('currententrychange',() => {
    if (session && roomHere() !== session.room) finish(session,'room-changed');
  });
  window.addEventListener('pagehide',() => {
    navigated = true; pending = null; if (session) finish(session,'page-left'); registered.clear();
  },{once:true});
  Object.defineProperty(window,api,{value:Object.freeze({start,stop}),configurable:false,writable:false});
})();
