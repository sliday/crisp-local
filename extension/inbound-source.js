// A capability exists only for a single top-frame Meet room and a single start.
// This module lives in OFFSCREEN, never MAIN. No stream IDs leave private runtime messages.
const prefix = 'crisp-inbound-v1:';
export const inboundKey = k => typeof k === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(k);
const roomOf = u => typeof u === 'string' && /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?(?:[?#].*)?$/.exec(u)?.[1];
const bytes = 4096 * 4;
const base64 = /^[A-Za-z0-9+/]+==$/; // 16,384 bytes: exactly two padding characters.
const drop = p => { try { p.disconnect(); } catch {} };
const missing = 'Meet audio relay unavailable. Start recording again in this call.';
export function inboundPorts(runtime, {timer=setTimeout, cancel=clearTimeout, now=()=>performance.now()}={}) {
  const pending = new Set(); let active = null;
  function matches(p, a) {
    return a.mode === 'meet-inbound' && p.key === a.key && p.tabId === a.tabId && p.room === a.room;
  }
  function forget(p) { pending.delete(p); cancel(p.expiry); }
  function fail(a, reason = missing) {
    if (active !== a || a.closed) return;
    close(a); a.onFault(reason);
  }
  function close(a) {
    if (a.closed) return;
    a.closed = true; cancel(a.timer); a.resolve(false);
    if (a.peer) drop(a.peer.port);
  }
  function remaining(a,t) {
    return Math.min(5000 - (t-a.stateAt), a.sources>0 ? 5000 - (t-a.pcmAt) : 5000);
  }
  function tick(a) {
    if (a.closed) return;
    const left = remaining(a,now());
    // Heartbeats even with no peers prove the relay is working. Conversely a
    // relay that announces peers but no longer delivers samples is NOT solo.
    if (left <= 0) return fail(a, a.sources == null ? 'Meet audio relay handshake timed out.' : missing);
    a.timer = timer(()=>tick(a), left);
  }
  function pair(p, a) {
    forget(p); a.peer = p;
    try { p.port.postMessage({type:'armed'}); } catch { fail(a); }
  }
  function connect(port) {
    if (typeof port.name !== 'string' || !port.name.startsWith(prefix)) return;
    const key = port.name.slice(prefix.length), s = port.sender, room = roomOf(s?.url);
    if (!inboundKey(key) || s?.id !== runtime.id || !room || !Number.isSafeInteger(s.tab?.id) || s.tab.id < 0 || s.frameId !== 0) return drop(port);
    const p = {key, tabId:s.tab.id, room, port};
    if (active ? (active.closed || active.peer || !matches(p,active)) : pending.size >= 4) return drop(port);
    port.onDisconnect.addListener(()=>{ forget(p); if (active?.peer === p) fail(active); });
    port.onMessage.addListener(m=>{
      const a = active; if (!a || a.closed || a.peer !== p) return; // Pending ports cannot supply even a heartbeat.
      // A late heartbeat cannot revive an expired lease when Chrome delayed timers.
      if (remaining(a,now()) <= 0) return fail(a, a.sources == null ? 'Meet audio relay handshake timed out.' : missing);
      try {
        if (m?.type === 'state' && Number.isInteger(m.sources) && m.sources >= 0 && m.sources <= 64) {
          a.stateAt = now(); if (!(a.sources>0) && m.sources>0) a.pcmAt = a.stateAt;
          if (a.sources !== m.sources) { a.sources = m.sources; a.onState(m.sources); }
          a.resolve(true); port.postMessage({type:'pong'}); return;
        }
        if (m?.type !== 'pcm' || !(a.sources>0) || typeof m.data !== 'string' || m.data.length !== 21848 || !base64.test(m.data)) return fail(a);
        const raw = atob(m.data); if (raw.length !== bytes) return fail(a);
        const samples = new Float32Array(bytes/4), view = new Uint8Array(samples.buffer);
        for (let i=0;i<bytes;i++) view[i] = raw.charCodeAt(i);
        for (let i=0;i<samples.length;i++) if (!Number.isFinite(samples[i])) return fail(a);
        a.pcmAt = now(); a.onPCM(samples); port.postMessage({type:'ack'});
      } catch { fail(a); }
    });
    if (active) pair(p,active);
    else { pending.add(p); p.until=now()+5000; p.expiry = timer(()=>{ forget(p); drop(port); },5000); }
  }
  return {connect, begin(m,{onPCM,onState,onFault}) {
    let resolve; const ready = new Promise(r=>{ resolve=r; });
    const a = active = {tabId:m.tabId,room:m.room,key:m.streamId,mode:m.mode,resolve,stateAt:now(),onPCM,onState,onFault};
    for (const p of pending) {
      if (!a.peer && now()<p.until && matches(p,a)) pair(p,a); else { forget(p); drop(p.port); }
    }
    if (m.mode === 'meet-inbound') tick(a); // Other capture modes reject every inbound port.
    return {ready,close:()=>close(a),release:()=>{close(a); if(active===a) active=null;}};
  }};
}

// Keep both the inter-thread message queue and the render-thread jitter FIFO
// bounded when the audio context is slow or suspended. Never replay a backlog.
export async function makeInboundSource(ctx,runtime,onFault,Node = AudioWorkletNode) {
  if (ctx.sampleRate !== 48000) throw Error('Meet relay requires 48 kHz.');
  await ctx.audioWorklet.addModule(runtime.getURL('dsp/inbound-fifo.js'));
  const node = new Node(ctx,'crisp-inbound-fifo',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1]});
  let outstanding = 0, closed = false;
  node.onprocessorerror = onFault;
  node.port.onmessage = ({data})=>{ if(data==='ack') outstanding=Math.max(0,outstanding-1); };
  return {node,push(samples){ if (closed || outstanding>=3) return; outstanding++; node.port.postMessage(samples,[samples.buffer]); },
    clear(){if(!closed) node.port.postMessage('clear');}, close(){if(closed)return; closed=true; node.onprocessorerror=null; node.disconnect(); node.port.close();}};
}
