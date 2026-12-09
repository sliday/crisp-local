// Isolated world only. Meet cannot send commands or access the recorder UI.
(() => {
  'use strict';
  if (window.top !== window || location.origin !== 'https://meet.google.com') return;
  const instance = Symbol.for('crisp-local:meet-widget');
  const runtime = chrome.runtime, extensionId = runtime.id;
  const previous = globalThis[instance];
  if (previous?.active()) return;
  previous?.retire();
  const room = () => /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?(?:[?#].*)?$/.exec(location.href)?.[1];
  let host, ui, call, timer, dead = false, seq = 0, poll = 0, command = '', possiblyLive = false;
  let witnessedCapture = false, dismissedReceipt = false, includeMic = true, minimized = false;
  let last = {phase:'checking', mic:false}, ended = false, joined = false, onLobby = false, nextEndCheck = 0, lastAutoStop = 0;
  const message = (op, extra) => runtime.sendMessage({type:'crisp:widget', op, ...extra});
  const node = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };
  function active() { try { return !dead && !!runtime.id; } catch { return false; } }
  function here() { return active() && host?.isConnected && call && room() === call; }
  function button(label, cls, fn) {
    const b = node('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', e => {
      if (!here() || !e.isTrusted || b.hidden || b.disabled) return;
      e.preventDefault(); e.stopPropagation(); fn();
    });
    return b;
  }
  function probe(m, s, reply) {
    if (!active() || s.id !== extensionId || s.tab || s.documentId || (s.url && s.url !== runtime.getURL('worker.js'))) return;
    if (m?.type === 'crisp:current-room') reply(room() || null);
    if (m?.type === 'crisp:admission') reply(here() && !document.hidden && !endScreen() && checkJoined()
      ? {room:call,includeMic,capturePolicy:'meeting-two-sided-v1'} : null);
  }
  runtime.onMessage.addListener(probe);

  // Look only for named Meet exit controls, never participant tiles, chat or
  // transcripts. Require two affirmative, visible signals in one UI region.
  // An absent hang-up button, a hidden tab or a leave-confirmation dialog is
  // *not* evidence that the meeting ended. Unknown translations fail closed.
  const exits = "//*[self::button or self::a or @role='button'][@aria-label='Return to home screen' or normalize-space(.)='Return to home screen']";
  const partners = ".//*[((self::button or self::a or @role='button') and (@aria-label='Rejoin' or normalize-space(.)='Rejoin')) or ((self::h1 or self::h2 or @role='heading') and (normalize-space(.)='You left the meeting' or normalize-space(.)='The meeting has ended' or normalize-space(.)='Your host ended the meeting for everyone'))]";
  function found(xpath, base) { return document.evaluate(xpath, base, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null); }
  function visible(n) { return n.isConnected && n.getClientRects().length > 0 && n.checkVisibility({checkVisibilityCSS:true, checkOpacity:true}); }
  // A room URL and the disappearance of a Join button are not admission.
  const joinButtons = "//*[self::button or @role='button'][normalize-space(.)='Join now' or normalize-space(.)='Ask to join' or @aria-label='Join now' or @aria-label='Ask to join']";
  const leaveButtons = "//*[self::button or @role='button'][starts-with(@aria-label,'Leave call') or starts-with(@aria-label,'Leave meeting') or @data-tooltip='Leave call']";
  function present(xpath) { const hits=found(xpath,document); for(let i=0;i<hits.snapshotLength;i++) if(visible(hits.snapshotItem(i))) return true; return false; }
  function checkJoined() { onLobby = present(joinButtons); return joined = present(leaveButtons) && !onLobby; }
  function endScreen() {
    const matches = found(exits, document);
    for (let i=0; i<matches.snapshotLength; i++) {
      const home = matches.snapshotItem(i);
      if (!visible(home)) continue;
      let region = home.parentElement;
      for (let depth=0; region && region !== document.body && region !== document.documentElement && depth<4; depth++, region=region.parentElement) {
        const peers = found(partners, region);
        for (let j=0; j<peers.snapshotLength; j++) if (visible(peers.snapshotItem(j))) return true;
      }
    }
    return false;
  }
  const titles = {
    checking:'Checking recorder…', idle:'Ready', requestingStart:'Starting…', requestingStop:'Requesting stop…',
    starting:'Starting…', recording:'REC', stopping:'Saving…', saved:'Saved locally', pending:'Delivery pending',
    error:'Recording failed', 'other-call':'Another meeting', unavailable:'Status unavailable', stale:'Widget disconnected'
  };
  const startable = phase => ['idle','saved','pending','error'].includes(phase);
  const noAudioNotice = 'Saved, but no mic or remote audio was active.';
  const knownDetails = {
    error:new Set(['Local helper unavailable. Open Crisp Local on this Mac, then try Record again.',
      'Rejoin this Meet once to enable the updated Record button.',
      'Could not connect to this call’s audio. No recording started.',
      'Could not open microphone. Allow mic access in Recorder settings or turn Mic off.',
      'Recording could not start. Check this Meet tab and the local helper, then try again.',
      'Meet audio relay unavailable. Start recording again in this call.']),
    saved:new Set(['Recovered audio saved (incomplete recording).','Meet audio relay lost. Recovered audio saved (incomplete recording).',noAudioNotice]),
    pending:new Set(['Meet audio relay lost. Incomplete audio is in the local outbox.'])
  };
  function paint() {
    if (!ui) return;
    const p = command === 'start' ? 'requestingStart' : command === 'stop' ? 'requestingStop' : last.phase;
    const live = p === 'recording', ready = startable(p) && !ended && joined;
    // Keep the dismissible receipt visible after leaving a recorded call even if
    // Meet changes its post-call exit screen DOM, unless the user returned to lobby.
    const receipt = (ended || (!joined && !onLobby)) && witnessedCapture && !dismissedReceipt && ['saved','pending','error'].includes(p);
    const show = receipt || (joined && !ended) || possiblyLive || ['requestingStop','stopping'].includes(p);
    host.hidden = !show;
    host.style.setProperty('display',show ? 'block' : 'none','important');
    const canMinimize = p === 'idle' && ready && !receipt;
    if (!canMinimize) minimized = false;
    ui.card.dataset.phase = p;
    ui.card.dataset.compact = canMinimize ? 'true' : 'false';
    ui.card.dataset.minimized = minimized ? 'true' : 'false';
    const noAudio = p === 'saved' && last.help === noAudioNotice;
    const partial = p === 'saved' && !!last.help && !noAudio, incompletePending = p === 'pending' && !!last.help;
    ui.card.dataset.partial = partial || incompletePending || noAudio ? 'true' : 'false';
    const title = noAudio ? 'Saved (no audio)' : partial ? 'Partial recording saved' : incompletePending ? 'Partial audio pending' : ended && p === 'idle' ? 'Meeting ended' : titles[p];
    if (ui.title.textContent !== title) ui.title.textContent = title;
    ui.title.hidden = minimized;
    const n = last.elapsed;
    ui.time.hidden = minimized || !live || !Number.isSafeInteger(n) || n < 0;
    ui.time.textContent = ui.time.hidden ? '' : `${Math.floor(n/60)}:${String(n%60).padStart(2,'0')}`;
    ui.minimize.hidden = !canMinimize;
    ui.minimize.textContent = minimized ? 'Open' : 'Hide';
    ui.minimize.setAttribute('aria-label', minimized ? 'Expand Crisp recorder' : 'Minimize Crisp recorder');
    ui.minimize.setAttribute('aria-expanded', String(!minimized));
    ui.record.hidden = minimized || !ready;
    ui.record.textContent = ['saved','pending'].includes(p) ? 'New recording' : 'Record';
    ui.micToggle.hidden = minimized || !ready;
    ui.micToggle.textContent = includeMic ? 'Mic: On' : 'Mic: Off';
    ui.micToggle.setAttribute('aria-pressed', String(includeMic));
    ui.micToggle.title = includeMic ? 'Recording your mic + other participants. Click to exclude your mic.' : 'Recording other participants only. Click to include your mic.';
    ui.micOff.hidden = minimized || !(live && last.mic === true);
    const admissionPending = p === 'requestingStart' || p === 'starting';
    ui.stop.hidden = minimized || !(live || p === 'requestingStart' || p === 'starting' || (p === 'unavailable' && (possiblyLive || joined)));
    ui.stop.textContent = admissionPending ? 'Cancel start' : 'Stop';
    ui.library.hidden = minimized || !['saved','pending','error'].includes(p);
    ui.dismiss.hidden = minimized || !receipt;
    ui.consent.hidden = minimized || !ready;
    const disclosure = 'Record only if everyone agrees.';
    ui.consent.textContent = disclosure;
    ui.record.title = (includeMic ? 'Record Meet audio + your mic. ' : 'Record incoming Meet audio only. ') + disclosure;
    ui.privacy.hidden = minimized || !(live || (ready && !canMinimize) || (p === 'unavailable' && (possiblyLive || joined)));
    const liveMicLabel = last.mic === true ? 'Mic on + other participants.' : last.mic === false ? 'Other participants only. Your mic is off.' : 'Recording active.';
    const privacyText = live ? liveMicLabel : ready ? (includeMic ? 'Your mic + other participants.' : 'Other participants only. Your mic is off.') : 'Capture may still be active.';
    if (ui.privacy.textContent !== privacyText) ui.privacy.textContent = privacyText;
    const remote = last.remoteSources === 0 ? 'Waiting for a remote audio track.' :
      last.remoteSources > 0 ? `${last.remoteSources} remote audio track${last.remoteSources === 1 ? '' : 's'} connected.` : '';
    const note = {
      recording:remote,
      requestingStart:'Waiting for meeting audio.',
      starting:'Waiting for meeting audio.', stopping:'Finishing the recording.',
      saved:noAudio ? 'Mic was off and no other participants spoke.' : partial ? 'Some audio may be missing. Check the local files.' : receipt ? 'Find this session in Recordings.' : 'Starting again creates a separate recording.',
      pending:(incompletePending ? 'Incomplete audio is kept in this browser.' : 'Audio is kept in this browser.')+' Delivery to this Mac will retry.',
      error:last.help || 'Check Recordings for details before trying again.',
      'other-call':'This widget cannot control a different meeting.',
      unavailable:'Cannot confirm recording status. Crisp will retry.',
      stale:'When safe, refresh this Meet tab to reconnect.'
    }[p] || '';
    if (ui.note.textContent !== note) ui.note.textContent = note;
    ui.note.hidden = minimized || !note;
  }
  function accept(r) {
    const p = r?.phase === 'idle' && ['saved','pending','error'].includes(r.outcome) ? r.outcome :
      ['idle','starting','recording','stopping','other-call'].includes(r?.phase) ? r.phase : 'unavailable';
    // Only render worker diagnostics allowlisted for this outcome. Absence of a count is not zero.
    last = {phase:p, mic:typeof r?.mic === 'boolean' ? r.mic : null, elapsed:r?.elapsed, help:knownDetails[p]?.has(r?.detail) ? r.detail : '',
      remoteSources:Number.isInteger(r?.remoteSources) && r.remoteSources >= 0 && r.remoteSources <= 64 ? r.remoteSources : null};
    if (p === 'recording' || p === 'starting') { possiblyLive = witnessedCapture = true; dismissedReceipt = false; minimized = false; }
    else if (!['unavailable','checking'].includes(p)) possiblyLive = false;
    paint();
  }
  function failed(err) {
    if (!active() || /extension context invalidated/i.test(String(err))) {
      dead = true; clearInterval(timer); command = ''; possiblyLive = false; last = {phase:'stale', mic:false}; paint();
    } else accept({phase:'unavailable'});
  }
  async function act(op, extra) {
    if (!here() || (command && !(command === 'start' && op === 'stop'))) return;
    const version = ++seq; command = op;
    if (op === 'start') { dismissedReceipt = false; possiblyLive = witnessedCapture = true; minimized = false; }
    paint();
    try {
      const r = await message(op, extra);
      if (version !== seq || !here()) return;
      command = '';
      if (op !== 'library') accept(r); else paint();
    } catch (e) { if (version === seq && ui) { command = ''; failed(e); } }
    finally { if (version === seq) command = ''; }
  }
  // An actual document departure can stop; never stop on visibility
  // loss, a proposed navigation, or a Leave button that might open a dialog.
  // Worker tab removal / URL-change guards cover departures after room change.
  function pagehide(e) {
    if (!e.isTrusted || !here()) return;
    if (possiblyLive) void act('stop');
  }
  function unmount() {
    seq++; poll = 0; command = ''; host?.remove(); host = ui = call = null;
    last = {phase:'checking', mic:false}; witnessedCapture = dismissedReceipt = minimized = false;
    joined = onLobby = ended = possiblyLive = false; nextEndCheck = lastAutoStop = 0;
  }
  function mount(id) {
    for (const orphan of document.documentElement.querySelectorAll(`:scope > aside[data-crisp-local-widget="${extensionId}"][aria-label="Crisp Local call recorder"]`)) {
      if (!orphan.childNodes.length) orphan.remove();
    }
    call = id; host = node('aside'); host.setAttribute('data-crisp-local-widget', extensionId); host.setAttribute('aria-label','Crisp Local call recorder');
    const css = {all:'initial',display:'none',position:'fixed',left:'max(12px,env(safe-area-inset-left))',bottom:'max(76px,calc(env(safe-area-inset-bottom) + 70px))','z-index':'2147483645','max-width':'calc(100vw - 24px)'};
    for (const [k,v] of Object.entries(css)) host.style.setProperty(k,v,'important');
    const root = host.attachShadow({mode:'closed'}), style = node('style');
    style.textContent = `:host{color-scheme:dark}*{box-sizing:border-box}[hidden]{display:none!important}.card{--pad:12px;--btn-r:8px;--card-r:calc(var(--btn-r) + var(--pad));width:276px;max-width:calc(100vw - 24px);font:13px/1.42 system-ui,-apple-system,sans-serif;letter-spacing:normal;color:#f1f5f2;background:rgba(20,29,25,.94);border:1px solid rgba(169,223,191,.18);border-radius:var(--card-r);padding:var(--pad);box-shadow:0 10px 30px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.05);backdrop-filter:blur(12px)}.card[data-compact=true]{--pad:8px;--btn-r:8px;width:auto;min-width:228px}.card[data-minimized=true]{--pad:5px;--btn-r:999px;--card-r:999px;width:auto;min-width:0;padding:5px 6px 5px 11px}.row,.actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.brand{font-size:11px;font-weight:680;color:#9fc0ad;letter-spacing:.03em}.mark{width:7px;height:7px;border-radius:50%;background:#9fc0ad;flex-shrink:0}.status{font-size:13.5px;font-weight:650;line-height:1.3;letter-spacing:-.01em}.time{font-variant-numeric:tabular-nums;margin-left:auto;font-size:12.5px;font-weight:600;color:#edf4ee}.min-btn{margin-left:auto;font-size:11px;font-weight:600;padding:3px 9px;min-height:24px;border-color:transparent;border-radius:var(--btn-r);color:#9eb5a8}.min-btn:hover{background:rgba(255,255,255,.08);color:#edf4ef}.card[data-phase=recording] .mark,.card[data-phase=error] .mark{background:#ff8f85}.card[data-phase=recording] .status{color:#ffb6ad}.card[data-phase=saved] .mark{background:#8ee0b2}.card[data-phase=saved][data-partial=true] .mark,.card[data-phase=pending] .mark,.card[data-phase=unavailable] .mark{background:#f2c679}.card:is([data-phase=requestingStart],[data-phase=starting],[data-phase=requestingStop],[data-phase=stopping]) .mark{background:#9de3ff;animation:crisp-pulse 1.4s ease-in-out infinite}@keyframes crisp-pulse{0%,100%{opacity:1}50%{opacity:.35}}@media(prefers-reduced-motion:reduce){.mark,button{animation:none!important;transition:none!important}}.note,.consent,.privacy{margin:6px 0 0;padding-inline:2px}.note,.consent{font-size:11.5px;color:#aebeb5}.privacy{font-size:12px;color:#e4eee8}.actions{margin-top:10px}.card[data-compact=true] .actions{margin-top:8px}.actions:not(:has(button:not([hidden]))){display:none}button{font:600 12px/1.35 system-ui,-apple-system,sans-serif;border:1px solid rgba(169,223,191,.22);border-radius:var(--btn-r);color:#e5eee8;background:rgba(255,255,255,.03);min-height:30px;padding:5px 11px;cursor:pointer;touch-action:manipulation;transition:background-color .14s ease,border-color .14s ease,color .14s ease}button:focus-visible{outline:2px solid #9de3ff;outline-offset:2px}button:hover{background:rgba(255,255,255,.09)}button:disabled{opacity:.6}.record{color:#11291c;background:#b5e3c9;border-color:transparent}.record:hover{background:#c6edd7}.mic-toggle[aria-pressed=true]{background:rgba(142,224,178,.14);border-color:rgba(142,224,178,.36);color:#d7f1e1}.card:is([data-phase=saved],[data-phase=pending]) .library{color:#11291c;background:#b5e3c9;border-color:transparent}.card:is([data-phase=saved],[data-phase=pending]) .library:hover{background:#c6edd7}.card:is([data-phase=saved],[data-phase=pending]) .record{background:rgba(255,255,255,.03);color:#e5eee8;border-color:rgba(169,223,191,.22)}.card:is([data-phase=saved],[data-phase=pending]) .record:hover{background:rgba(255,255,255,.09)}.stop{background:#ffd0c9;color:#3b201f;border-color:transparent}.stop:hover{background:#ffe0db}`;
    const card = node('div','card'), row = node('div','row'), actions = node('div','actions');
    const title = node('span','status'), time = node('span','time'), note = node('div','note'), privacy = node('div','privacy');
    title.setAttribute('role','status'); privacy.setAttribute('role','status'); privacy.id='crisp-mic-state'; time.setAttribute('aria-label','Elapsed recording time');
    const consent = node('div','consent'); consent.id = 'crisp-consent';
    const minimize = button('Hide','min-btn',() => { minimized = !minimized; paint(); });
    const micToggle = button('Mic: On','mic-toggle',() => { includeMic = !includeMic; paint(); });
    const record = button('Record','record',() => {
      if (!startable(last.phase) || ended || endScreen() || !checkJoined()) { paint(); return; }
      void act('start',{consent:true,includeMic,capturePolicy:'meeting-two-sided-v1'});
    });
    record.setAttribute('aria-describedby',consent.id);
    const micOff = button('Mic off','',() => void act('mic-off'));
    const stop = button('Stop','stop',() => void act('stop'));
    const library = button('Recordings','library',() => void act('library'));
    const dismiss = button('Dismiss','',() => { dismissedReceipt = true; paint(); });
    ui = {card,title,time,note,privacy,record,micToggle,micOff,stop,consent,library,dismiss,minimize};
    actions.append(stop,micOff,library,record,micToggle,dismiss);
    const mark = node('span','mark'); mark.setAttribute('aria-hidden','true');
    row.append(mark,node('span','brand','Crisp'),title,time,minimize);
    card.append(row,privacy,note,consent,actions); root.append(style,card); document.documentElement.append(host); paint();
  }
  async function tick() {
    if (!active()) {
      if (!dead && host?.isConnected && room() === call) failed('Extension context invalidated');
      else if (room() !== call || !host?.isConnected) retire();
      return;
    }
    const id = room();
    if (id !== call || (host && !host.isConnected)) { unmount(); if (id) mount(id); }
    if (!ui || command || poll) return;
    const now = Date.now();
    if (now >= nextEndCheck) { ended = endScreen(); checkJoined(); nextEndCheck = now + 2500; paint(); }
    if (ended && now >= lastAutoStop && possiblyLive) {
      lastAutoStop = now + 3000; await act('stop'); return;
    }
    if (document.hidden && !possiblyLive) return;
    const version = ++seq; poll = version;
    try { const r = await message('status'); if (version === seq && here()) accept(r); }
    catch (e) { if (version === seq && ui) failed(e); }
    finally { if (poll === version) poll = 0; }
  }
  function retire() {
    dead = true; clearInterval(timer); unmount();
    try { runtime.onMessage.removeListener?.(probe); } catch { /* Old extension context already gone. */ }
    document.removeEventListener('visibilitychange',tick); window.removeEventListener('pageshow',tick);
    window.removeEventListener('pagehide',pagehide); window.navigation?.removeEventListener('currententrychange',tick);
  }
  globalThis[instance] = {active,retire};
  timer = setInterval(tick,1000); document.addEventListener('visibilitychange',tick);
  window.addEventListener('pagehide',pagehide); window.addEventListener('pageshow',tick);
  window.navigation?.addEventListener('currententrychange',tick); void tick();
})();
