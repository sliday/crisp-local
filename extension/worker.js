// MV3 service worker. Grants belong to this extension and the selected tab. No
// stream ID, bearer, device identifier, helper response or engine detail is ever
// returned to content scripts. All media and the durable journal live offscreen.
'use strict';
const enginePath = 'background-recorder.html';
const engineURL = chrome.runtime.getURL(enginePath);
const roomOf = url => /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?(?:[?#].*)?$/.exec(url || '')?.[1] || null;
const cleanMeetingTitle = (raw, room) => {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/^\s*(?:Google\s+)?Meet\s*[-–—:|•·]\s*/i, '')
    .replace(/\s*[-–—:|•·]\s*(?:Google\s+)?Meet\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /^(?:google\s+)?meet$/i.test(cleaned) || (room && cleaned.toLowerCase() === room.toLowerCase())) return '';
  return cleaned.slice(0, 120);
};
const validTab = id => Number.isSafeInteger(id) && id >= 0;
const bound = (a, b) => a && a.tabId === b.tabId && a.room === b.room;
const idle = () => ({phase:'idle', mic:false, elapsed:0});
const phases = new Set(['idle','starting','recording','stopping']);
const capturePolicy = 'meeting-two-sided-v1';
const unavailableCall = 'Rejoin this Meet once to enable the updated Record button.';
const inboundTrouble = 'Could not connect to this call’s audio. No recording started.';
// Start authority is bound to the exact top-frame document that owns the trusted click.
async function mainHook(t,op,key,proof){
  const rows=await chrome.scripting.executeScript({target:{tabId:t.tabId,documentIds:[t.documentId]},world:'MAIN',func:async (op,key,room,proof)=>{
    const api=globalThis.__crispMeetInboundV1;
    if(!api)return {ok:false,error:'observer-late'};
    const r=op==='start'?await api.start(key,room,proof):api.stop(key);
    return {ok:r?.ok===true,error:r?.error==='observer-late'?'observer-late':r?.error==='invalid-proof'?'invalid-proof':''};
  },args:[op,key,t.room,proof??null]});
  return rows.find(x=>x.documentId===t.documentId&&x.frameId===0)?.result;
}
function relay(t,op,key){return chrome.tabs.sendMessage(t.tabId,{type:'crisp:inbound-'+op,room:t.room,key},{documentId:t.documentId});}
async function tear(t,key){await Promise.allSettled([relay(t,'disarm',key),mainHook(t,'stop',key)]);}
const usedKey = 'crispUsedOutbox';
const ttl = 120000;
let creating, connecting, starting, recovering;
const changing = new Map();
const notices = new Map();
const genericFailure = 'Recording could not start. Check this Meet tab and the local helper, then try again.';
const helperFailure = 'Local helper unavailable. Open Crisp Local on this Mac, then try Record again.';
const traceStages = new Set((
  'widget-start toolbar-start document-check document-failed start-busy already-active mic-check mic-denied ' +
  'offscreen-open offscreen-failed settings-failed helper-connect helper-failed helper-ready capture-request capture-failed ' +
  'proof-request proof-failed relay-arm relay-arm-failed main-start main-failed observer-late invalid-proof main-ready ' +
  'engine-start engine-verified engine-recording engine-failed engine-no-reply engine-audio-timeout relay-handshake-failed ' +
  'relay-engine-timeout engine-mic-failed engine-journal-failed engine-audio-failed engine-encoder-failed engine-busy ' +
  'engine-helper-failed stop-pending tab-changed start-cancelled'
).split(' '));
const traceKey = 'crispStartTrace', traceLimit = 80;
let traceRows, writingTrace = false;
const pendingTrace = [];
// One writer, bounded even when storage is slow. Never wait for diagnostics to
// grant media, and never issue storage calls during the time-limited MAIN handoff.
function flushTrace() {
  if (writingTrace || !pendingTrace.length || starting?.handoff) return;
  writingTrace = true;
  void Promise.resolve().then(async () => {
    if (starting?.handoff) return;
    if (!traceRows) {
      await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
      if (starting?.handoff) return;
      const saved = (await chrome.storage.local.get(traceKey))[traceKey];
      traceRows = (Array.isArray(saved) ? saved.slice(-traceLimit) : []).filter(e =>
        traceStages.has(e?.stage) && Number.isSafeInteger(e.at) && e.at >= 0 && e.at <= 8640000000000000
      ).map(({at,stage}) => ({at,stage}));
    }
    if (starting?.handoff) return;
    traceRows = traceRows.concat(pendingTrace.splice(0)).slice(-traceLimit);
    await chrome.storage.local.set({[traceKey]:traceRows});
  }).catch(() => { if (!traceRows) pendingTrace.length = 0; }).finally(() => { writingTrace = false; flushTrace(); });
}
function trace(stage) {
  if (!traceStages.has(stage)) return;
  pendingTrace.push({at:Date.now(),stage});
  if (pendingTrace.length > traceLimit) pendingTrace.shift();
  flushTrace();
}
// Only exact known engine notices become more specific than the generic failure.
const startErrors = new Map([
  ['Meet audio relay handshake timed out.', ['relay-engine-timeout',inboundTrouble]],
  ['Meet audio relay unavailable.', ['relay-handshake-failed',inboundTrouble]],
  ['Meet audio relay unavailable. Start recording again in this call.', ['relay-handshake-failed',inboundTrouble]],
  ['Browser audio did not start. Try recording again.', ['engine-audio-timeout','Browser audio timed out. Try recording again.']],
  ['Could not open the local audio journal.', ['engine-journal-failed','Could not open the local audio journal.']],
  ['Could not commit the local audio journal.', ['engine-journal-failed','Could not commit the local audio journal.']],
  ['Could not open microphone. Allow mic access in Recorder settings or turn Mic off.', ['engine-mic-failed','Could not open microphone. Allow mic access in Recorder settings or turn Mic off.']],
  ['Could not start browser audio or the noise filter.', ['engine-audio-failed','Could not start browser audio or the noise filter.']],
  ['Could not start both audio encoders.', ['engine-encoder-failed','Could not start both audio encoders.']],
  ['Another Crisp recorder is open.', ['engine-busy','Another Crisp recorder is open.']],
  ['Local helper unavailable.', ['engine-helper-failed',helperFailure]],
  ['Local helper unavailable. Start the Crisp helper and try again.', ['engine-helper-failed',helperFailure]],
]);

async function context(documentId) {
  const rows = await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'], documentUrls:[engineURL], ...(documentId ? {documentIds:[documentId]} : {})});
  return rows.find(c => c.contextType === 'OFFSCREEN_DOCUMENT' && c.documentUrl === engineURL && (!documentId || c.documentId === documentId));
}
async function isEngineSender(s) {
  if (s.frameId > 0) return false; // The recorder is always the top frame.
  if (s.documentId != null) return typeof s.documentId === 'string' && s.documentId.length > 0 && !!await context(s.documentId);
  // Some Chrome builds omit both tab and documentId in messages from OFFSCREEN.
  // Look up *all* contexts at the URL, not just OFFSCREEN: a duplicate/options
  // tab or popup makes attribution ambiguous. Never return a token in that case.
  const rows = await chrome.runtime.getContexts({documentUrls:[engineURL]});
  const row = rows[0];
  return rows.length === 1 && row.contextType === 'OFFSCREEN_DOCUMENT' && row.documentUrl === engineURL &&
    row.tabId === -1 && typeof row.documentId === 'string' && row.documentId.length > 0;
}
function ensureEngine() {
  return creating ||= (async () => {
    if (!await context()) await chrome.offscreen.createDocument({url:enginePath, reasons:['USER_MEDIA'], justification:'Record only the explicitly selected meeting audio and safely deliver its journal without a recorder window.'});
  })().finally(() => { creating = null; });
}
function token() {
  return connecting ||= (async () => {
    const r = await chrome.runtime.sendNativeMessage('app.crisp_local.bridge', {op:'connect'});
    if (!/^[a-f0-9]{64}$/.test(r?.token || '')) throw Error('Helper unavailable');
    return r.token;
  })().finally(() => { connecting = null; });
}
async function engine(op, target = {}, args = {}) {
  const r = await chrome.runtime.sendMessage({type:'crisp:engine', op, tabId:target.tabId ?? null, room:target.room ?? null, ...args});
  if (!phases.has(r?.phase) || (r.phase !== 'idle' && (!validTab(r.tabId) || !/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(r.room)))) throw Error('Invalid recorder state');
  return r;
}
async function state() { return await context() ? engine('status') : idle(); }
// Read back instead of painting a potentially stale answer from a slow start/stop.
const badgeText = r => r.phase === 'recording' ? (r.mic === true ? 'MIC' : 'REC') : '';
let painting = Promise.resolve(), painted;
function badge() {
  return painting = painting.catch(() => {}).then(async () => {
    const r = await state();
    if (r.phase === 'recording') {
      await chrome.action.setBadgeBackgroundColor({color:'#c92a2a'});
      await chrome.action.setTitle?.({title:r.mic === true ? 'Recording Meet + your mic — use Stop in the Meet widget' : 'Recording incoming Meet audio — use Stop in the Meet widget'});
    } else {
      await chrome.action.setTitle?.({title:'Record this joined Meet (everyone must agree)'});
    }
    const text = badgeText(r);
    await chrome.action.setBadgeText({text}); painted = text;
  }).catch(async () => { await chrome.action.setBadgeText({text:''}); painted = ''; });
}
function recover(force = false) {
  if (recovering) return force ? recovering.then(() => recover(true)) : recovering;
  return recovering = (async () => {
    // Existing engines own their own retry loop; don't reset a live recorder on
    // worker wake. No native launch for an empty journal: recover requests a
    // token from this worker only when there are actually rows to deliver.
    if (await context()) return;
    if (!force && !(await chrome.storage.local.get(usedKey))[usedKey]) return;
    await ensureEngine();
    await engine('recover');
  })().finally(() => { recovering = null; });
}
async function current(t, requireActive = false, verifyDocument = false) {
  const tab = await chrome.tabs.get(t.tabId);
  if (requireActive && !tab.active) throw Error('Inactive tab');
  if ((tab.url && roomOf(tab.url) !== t.room) || (tab.pendingUrl && (requireActive || roomOf(tab.pendingUrl) !== t.room))) throw Error('Call changed');
  // Tab URL alone cannot distinguish two documents loaded at the same room URL.
  // Check the clicked document before opening any recorder resources.
  if (verifyDocument || !tab.url) {
    const target = verifyDocument ? {documentId:t.documentId} : {frameId:0};
    const call = await chrome.tabs.sendMessage(t.tabId,{type:'crisp:current-room'},target);
    if (call !== t.room) throw Error('Call changed');
  }
}
// The toolbar event gives us a tab, not a document ID. Take Chromium's top-frame
// document ID (no page data), then target ONLY that document on every admission check.
async function topDocument(tabId) {
  const rows = await chrome.scripting.executeScript({target:{tabId,frameIds:[0]},world:'ISOLATED',func:() => null});
  const doc = rows.length === 1 && rows[0].frameId === 0 && rows[0].documentId;
  if (typeof doc !== 'string' || !doc) throw Error('Call document unavailable');
  return doc;
}
async function admission(t) {
  const tab = await chrome.tabs.get(t.tabId);
  if (!tab.active || tab.pendingUrl || (tab.url && roomOf(tab.url) !== t.room) || !t.documentId) throw Error('Call changed');
  if (!(await chrome.windows.get(tab.windowId)).focused) throw Error('Inactive window');
  const answer = await chrome.tabs.sendMessage(t.tabId,{type:'crisp:admission'},{documentId:t.documentId});
  if (answer?.room !== t.room || answer.capturePolicy !== capturePolicy || typeof answer.includeMic !== 'boolean') throw Error('Current widget admission not confirmed');
  if (typeof t.includeMic === 'boolean' && answer.includeMic !== t.includeMic) throw Error('Mic choice changed during start');
  t.includeMic = answer.includeMic;
  const mt = cleanMeetingTitle(tab.title, t.room);
  if (mt) t.meetingTitle = mt;
  return answer;
}
function displayState(r, t) {
  if (!bound(r,t)) {
    // The verified engine transport can fail before it knows the target. An
    // unavailable status/stop is not proof of an idle recorder or a saved stop.
    if (r.phase === 'idle' && r.outcome === 'error' && r.tabId == null && r.room == null && r.detail === 'Local audio engine unavailable.') return {phase:'unavailable'};
    return r.phase === 'idle' ? idle() : {phase:'other-call'};
  }
  const safe = {phase:r.phase, mic:r.phase === 'recording' ? (typeof r.mic === 'boolean' ? r.mic : null) : false, elapsed:Math.min(86400, Math.max(0, Math.floor(Number(r.elapsed) || 0)))};
  if(r.mode==='meet-inbound'&&Number.isInteger(r.remoteSources))safe.remoteSources=Math.min(64,Math.max(0,r.remoteSources));
  if (['saved','pending','error'].includes(r.outcome)) safe.outcome = r.outcome;
  // Never relay free-form exception text. Expose only actionable known cases.
  if (safe.outcome === 'error' && ['Meet audio relay unavailable.','Meet audio relay unavailable. Start recording again in this call.'].includes(r.detail)) safe.detail = inboundTrouble;
  if (safe.outcome === 'saved' && ['Recovered audio saved (incomplete recording).','Meet audio relay lost. Recovered audio saved (incomplete recording).','Saved, but no mic or remote audio was active.'].includes(r.detail)) safe.detail = r.detail;
  if (safe.outcome === 'pending' && r.detail === 'Meet audio relay lost. Incomplete audio is in the local outbox.') safe.detail = r.detail;
  return safe;
}
function failure(t, detail) {
  const result = {...idle(), outcome:'error', detail};
  notices.set(t.tabId,{...t, result, expires:Date.now()+ttl});
  return result;
}
async function start(t, toolbar) {
  trace(toolbar ? 'toolbar-start' : 'widget-start');
  const fail = (stage, detail = genericFailure) => { trace(stage); return failure(t,detail); };
  if (!toolbar && !t.documentId) return fail('document-failed',unavailableCall);
  if (starting) { trace('start-busy'); return bound(starting,t) ? {phase:'starting'} : {phase:'other-call'}; }
  let failedAt = 'document-failed', detail = genericFailure;
  const attempt = starting = {...t, cancelled:false, sent:false};
  function check() { if (attempt.cancelled) throw Error('Cancelled'); }
  async function recheck() {
    failedAt = 'document-failed'; detail = genericFailure;
    await admission(t); check();
  }
  try {
    trace('document-check');
    await changing.get(t.tabId);
    check();
    if (toolbar) {
      await current(t,true); check();
      t.documentId = await topDocument(t.tabId); check(); attempt.documentId = t.documentId;
    }
    await recheck();
    // The engine coordinates its journal lease. A stalled upload of an old
    // recording must not hold up a fresh user gesture.
    failedAt = 'engine-no-reply';
    const active = await state(); check();
    if (active.phase !== 'idle') { trace('already-active'); return displayState(active,t); }
    notices.delete(t.tabId);
    await recheck();
    failedAt = 'offscreen-failed'; trace('offscreen-open');
    await ensureEngine(); check();
    // Never dispatch a capture command to an older or unverified offscreen engine.
    // Stop/status for an already active engine remain usable across worker wake.
    failedAt = 'engine-no-reply'; detail = unavailableCall;
    const confirmed = await engine('status'); check();
    if (confirmed.phase !== 'idle') return displayState(confirmed,t);
    if (confirmed.capturePolicy !== capturePolicy || (confirmed.outcome === 'error' && !confirmed.room)) return fail(failedAt,detail);
    failedAt = 'settings-failed'; detail = genericFailure;
    const settings = await chrome.storage.local.get('noiseBackend');
    check();
    failedAt = 'helper-failed'; detail = helperFailure; trace('helper-connect');
    const bearer = await token(); check(); trace('helper-ready');
    failedAt = 'settings-failed'; detail = genericFailure;
    await chrome.storage.local.set({[usedKey]:true});
    failedAt = 'document-failed';
    await recheck();
    failedAt = 'proof-failed'; detail = inboundTrouble; trace('proof-request');
    const streamId=crypto.randomUUID();
    const proof=await chrome.runtime.sendNativeMessage('app.crisp_local.bridge',{op:'authorize-inbound',room:t.room,key:streamId});check();
    if(proof?.ok!==true||!Number.isSafeInteger(proof.expires)||proof.expires<=Date.now()||proof.expires>Date.now()+30000||
      typeof proof.signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(proof.signature))return fail(failedAt,detail);
    attempt.key=streamId;
    failedAt = 'relay-arm-failed'; detail = unavailableCall; trace('relay-arm');
    const armed=await relay(t,'arm',streamId);check();if(armed?.ok!==true)return fail(failedAt,detail);
    failedAt = 'document-failed';
    await recheck();
    failedAt = 'main-failed'; detail = inboundTrouble; trace('main-start'); attempt.handoff = true;
    const ready=await mainHook(t,'start',streamId,{expires:proof.expires,signature:proof.signature});check();
    if(ready?.ok!==true) return ready?.error==='observer-late' ? fail('observer-late',unavailableCall) : fail(ready?.error==='invalid-proof' ? 'invalid-proof' : failedAt,detail);
    trace('main-ready');
    if(typeof streamId!=='string'||!streamId)throw Error('Missing stream');
    // MAIN has verified the signature and posted its port. The broker queues an
    // early port only briefly; send start immediately, with no I/O in between.
    check(); attempt.sent = true;
    const noiseBackend = ['werman','werman-gentle','classic'].includes(settings.noiseBackend) ? settings.noiseBackend : 'werman';
    failedAt = 'engine-no-reply'; detail = genericFailure; trace('engine-start');
    const command = engine('start',t,{streamId,token:bearer,includeMic:t.includeMic === true,noiseBackend,deviceId:'',mode:'meet-inbound',capturePolicy,...(t.meetingTitle ? {meetingTitle:t.meetingTitle} : {})});
    attempt.handoff = false; flushTrace();
    const r = await command;
    attempt.replied = true;
    check(); attempt.live = r.phase==='recording' && bound(r,t);
    if (attempt.live) trace('engine-recording');
    else if (r.phase === 'idle' && !['saved','pending'].includes(r.outcome)) {
      // Direct command replies can be unbound on preflight/verification failure.
      // Attribute only this reply (never a generic status poll) to this caller.
      const same = bound(r,t) || (r.tabId == null && r.room == null);
      const known = same && startErrors.get(r.detail);
      return known ? fail(...known) : fail('engine-failed');
    }
    return displayState(r,t);
  } catch {
    if (attempt.cancelled) { trace('start-cancelled'); return idle(); }
    return fail(failedAt,detail);
  } finally {
    attempt.handoff = false; flushTrace();
    // Stop can reach the engine before a dispatched start has been accepted.
    // Fence subsequent starts until a late success (or lost reply) is revoked.
    if(attempt.sent && (attempt.cancelled || !attempt.replied)) await engine('stop',t).catch(()=>{});
    if(attempt.key&&!attempt.live)await tear(t,attempt.key);
    if (starting === attempt) starting = null;
    void badge();
  }
}
async function widget(m,s) {
  const t = {tabId:s.tab.id, room:roomOf(s.url),documentId:s.documentId};
  if (!validTab(t.tabId) || (s.documentLifecycle && s.documentLifecycle !== 'active')) throw Error('Inactive document');
  if (!['start','status','stop','mic-off','library'].includes(m.op)) throw Error('Unknown control');
  if (m.op === 'start') {
    if (m.consent !== true || typeof m.includeMic !== 'boolean') throw Error('Explicit consent and mic choice required');
    t.includeMic = m.includeMic;
    return start(t,false);
  }
  await current(t);
  if (m.op === 'library') { await chrome.runtime.openOptionsPage(); return {opened:true}; }
  if (m.op === 'stop' && bound(starting,t)) {
    const a=starting;
    if (a.documentId && a.documentId !== t.documentId) return {phase:'unavailable'};
    if (!a.cancelled) trace('stop-pending');
    a.cancelled = true;
    if (a.sent) {
      // Do not poll status first: the engine may still be accepting start.
      try { const r=await engine('stop',t); void badge(); return displayState(r,t); }
      finally { if(a.key) await tear(a,a.key); }
    }
    if (a.key) await tear(a,a.key);
    // This attempt may still be reading status of an existing recording.
    // Cancel it AND check for a live engine before acknowledging Stop.
  }
  // If Chrome discarded the document (not just the worker), give the
  // durable outbox another owner. No native handshake on an empty journal.
  if (m.op === 'status' && !await context()) void recover().catch(() => {});
  const r = await state();
  if (m.op === 'status' && painted !== badgeText(r)) void badge();
  if (r.phase === 'idle') {
    if (starting && !starting.cancelled) return {phase:bound(starting,t) ? 'starting' : 'other-call'};
    if (m.op === 'status') {
      const n = notices.get(t.tabId); if (bound(n,t) && n.expires > Date.now()) return n.result;
    }
    return displayState(r,t);
  }
  if (!bound(r,t) || m.op === 'status') return displayState(r,t);
  const result = await engine(m.op,t); void badge(); return displayState(result,t);
}
function changed(tabId) {
  const a = starting?.tabId === tabId ? starting : null;
  if (a) { if (!a.cancelled) trace('tab-changed'); a.cancelled = true; }
  notices.delete(tabId);
  const previous = changing.get(tabId);
  const work = (async () => {
    if(a?.key&&!a.sent)await tear(a,a.key);
    await previous;
    if (a?.sent) {
      try { await engine('stop',a); } finally { if(a.key) await tear(a,a.key); }
    }
    const r = await state();
    if (r.phase !== 'idle' && r.tabId === tabId) await engine('stop',r);
    if (r.tabId === tabId) await badge();
  })().catch(() => {}).finally(() => { if (changing.get(tabId) === work) changing.delete(tabId); });
  changing.set(tabId,work);
  return work;
}
chrome.tabs.onRemoved.addListener(changed);
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === 'loading' || change.url) return changed(id);
});
chrome.action.onClicked.addListener(tab => {
  const call = roomOf(tab.url);
  if (validTab(tab.id) && call) return start({tabId:tab.id,room:call}, true);
}); // Chrome's built-in _execute_action shortcut dispatches this very event.
// Trusted options only. Never return target identity, engine details, or raw errors.
async function diagnoseEngine() {
  const result = {phase:'idle', verified:false, unboundFailure:false};
  try {
    if (await context()) {
      const r = await engine('status'); result.phase = r.phase;
      result.unboundFailure = r.outcome === 'error' && !r.room;
      result.verified = !result.unboundFailure;
    }
  } catch { result.phase = 'unavailable'; }
  try {
    const matches = (await chrome.tabs.query({url:'https://meet.google.com/*'})).filter(t => validTab(t.id) && roomOf(t.url));
    const tab = matches.find(t => t.active) || (matches.length === 1 && matches[0]);
    if (tab) {
      result.roomProbe = false;
      const rows = await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},world:'ISOLATED',func:()=>null});
      const documentId = rows.find(row=>row.frameId===0)?.documentId;
      if (documentId) { await current({tabId:tab.id,room:roomOf(tab.url),documentId},false,true); result.roomProbe = true; }
    }
  } catch { /* Probe is optional. No call control or capture on this path. */ }
  return result;
}
chrome.runtime.onMessage.addListener((m,s,reply) => {
  if (!m || s.id !== chrome.runtime.id) return;
  if (m.type === 'crisp:diagnose-engine' && s.frameId === 0 && s.url === chrome.runtime.getURL('options.html')) {
    diagnoseEngine().then(reply); return true;
  }
  if (m.type === 'crisp:widget' && s.tab && s.frameId === 0 && roomOf(s.url)) {
    widget(m,s).then(reply,() => reply({phase:'unavailable'})); return true;
  }
  // Some Chromium builds represent the offscreen top frame with tab id -1.
  // Neither that sentinel nor the URL is authority: match the live context below.
  if ((!s.tab || (s.tab.id === -1 && s.frameId === 0)) && s.url === engineURL && ['crisp:engine-refresh','crisp:engine-changed','crisp:engine-verify'].includes(m.type)) {
    (async () => {
      if (!await isEngineSender(s)) return {};
      if (m.type === 'crisp:engine-verify') { if (starting) trace('engine-verified'); return {offscreen:true}; }
      if (m.type === 'crisp:engine-refresh') return {token:await token()};
      await badge(); return {};
    })().then(reply,() => reply({})); return true;
  }
});
chrome.runtime.onInstalled.addListener(async ({reason}) => {
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  await chrome.storage.local.remove('token');
  if (reason !== 'install' && reason !== 'update') return;
  // Reloading an extension doesn't run declarative scripts in existing tabs.
  const matches = await chrome.tabs.query({url:'https://meet.google.com/*'});
  await Promise.allSettled(matches.filter(t => validTab(t.id) && /^https:\/\/meet\.google\.com\//.test(t.url || '')).map(t =>
    chrome.scripting.executeScript({target:{tabId:t.id,frameIds:[0]}, world:'ISOLATED', files:['inbound-relay.js','meet-widget.js']})));
  await recover(true).catch(() => {}); await badge();
});
chrome.runtime.onStartup.addListener(async () => { await recover(true).catch(() => {}); await badge(); });
// Worker wakes are not browser startups. Reconcile from the actual offscreen
// owner; never trust a storage flag or a prior badge as proof of capture.
void (async () => {
  await recover();
  const r = await state();
  if (r.phase !== 'idle') {
    try { await current(r); } catch { await engine('stop',r); }
  }
})().catch(() => {}).then(badge);
