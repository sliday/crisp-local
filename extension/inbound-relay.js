// ISOLATED, top frame. This transport never asks for media, changes playback, or opens
// a network connection. A same-origin page can observe the window handoff: the nonce
// binds one pending attempt; it is not evidence that page-supplied audio is authentic.
(() => {
  'use strict';
  const origin = 'https://meet.google.com';
  if (window !== window.top || location.origin !== origin) return;
  const rt = chrome.runtime, id = rt.id, worker = rt.getURL('worker.js');
  const slot = Symbol.for('crisp-local:inbound-relay-v1');
  if (globalThis[slot]?.active()) return; // Static injection and installation can race.
  globalThis[slot]?.retire();
  const roomOf = () => location.origin === origin && location.href.startsWith(origin + '/') &&
    /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/.exec(location.pathname)?.[1];
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const now = () => performance.now();
  const startupMs = 10000, staleMs = 5000, frames = 4096, rate = 48000, credits = 4;
  let session = null, dead = false;
  function active() { try { return !dead && !!rt.id; } catch { return false; } }
  function end(s) {
    if (!s || session !== s) return;
    session = null;
    window.removeEventListener('message', s.bind);
    clearInterval(s.tick); clearTimeout(s.expiry);
    if (s.page) {
      s.page.onmessage = s.page.onmessageerror = s.page.onclose = null;
      try { s.page.postMessage({type:'closed'}); } catch {}
      try { s.page.close(); } catch {}
    }
    if (s.engine) {
      try { s.engine.disconnect(); } catch {}
    }
    s.page = s.engine = null;
    s.key = null;
  }
  function here(s) {
    if (session !== s) return false;
    const t = now();
    if (!active() || roomOf() !== s.room || (!s.ready && t >= s.deadline) ||
        (s.ready && (t - s.pageSeen >= staleMs || t - s.engineSeen >= staleMs || t - s.acks[0] >= staleMs))) {
      end(s); return false;
    }
    return true;
  }
  function state(s) {
    // A window-transferred page port can carry PCM, not playback authority. A
    // receiver count (or a DOM audio element) cannot establish exclusive routing.
    s.engine.postMessage({type:'state', sources:s.sources, takeoverEligible:false});
    s.sentState = now();
  }
  // Burst capacity covers ordinary audio callback jitter, not faster-than-realtime streams.
  // Never accumulate PCM in a JS queue; no more than four messages may await engine ACKs.
  function credit(bucket, hz, cap, t) {
    bucket.n = Math.min(cap,bucket.n + (t - bucket.t) * hz / 1000); bucket.t = t;
    if (bucket.n < 1) return false;
    bucket.n--; return true;
  }
  function pageData(s, e) {
    if (!here(s)) return;
    const m = e.data, t = now();
    if (e.ports?.length || m?.type === 'error') { end(s); return; }
    if (!s.ready) { end(s); return; }
    try {
      switch (m?.type) {
        case 'ping':
          if (!credit(s.control,12,24,t)) return end(s);
          s.page.postMessage({type:'pong'}); break;
        case 'sources':
          if (!credit(s.control,12,24,t) || !Number.isInteger(m.count) || m.count < 0 || m.count > 64) return end(s);
          if (s.sources !== m.count) { s.sources = m.count; state(s); }
          break;
        case 'pcm': {
          const x = m.samples;
          if (!(x instanceof Float32Array) || x.length !== frames || x.byteOffset !== 0 ||
              !(x.buffer instanceof ArrayBuffer) || x.buffer.byteLength !== frames*4 || !s.sources ||
              s.acks.length >= credits || !credit(s.pacing,1.05*rate/frames,credits,t)) return end(s);
          // Reject non-finite/outlandish samples before crossing the extension boundary.
          // Ordinary mix overshoot is fine; clamp to the normal linear PCM range.
          for (let i=0; i<frames; ++i) {
            if (!Number.isFinite(x[i])) return end(s);
            if (x[i] > 1) x[i] = 1; else if (x[i] < -1) x[i] = -1;
          }
          s.acks.push(t);
          s.engine.postMessage({type:'pcm',data:btoa(String.fromCharCode(...new Uint8Array(x.buffer)))});
          break;
        }
        default: return end(s);
      }
      s.pageSeen = t;
    } catch { end(s); }
  }
  function engineData(s,m) {
    if (!here(s)) return;
    try {
      if (!s.ready) {
        if (m?.type !== 'armed') return end(s);
        clearTimeout(s.expiry); s.ready = true; s.engineSeen = s.pageSeen = now();
        // MAIN's initial source report, even when zero, is the readiness proof.
        // Merely receiving engine authorization must not announce a working source.
        s.page.postMessage({type:'ready'});
      } else if (m?.type === 'ack' && s.acks.length) {
        s.acks.shift(); s.engineSeen = now(); s.page.postMessage({type:'ack'});
      } else if (m?.type === 'pong') s.engineSeen = now();
      // Do not expose engine objects, messages, credentials, or even failure details.
      else end(s);
    } catch { end(s); }
  }
  function arm(room,key) {
    if (session) here(session); // Discard stale room before deciding ownership.
    if (session) return session.room === room && session.key === key;
    const t = now();
    const s = session = {room,key,deadline:t+startupMs,ready:false,sources:null,acks:[],
      pacing:{t,n:credits},control:{t,n:24}};
    s.bind = e => {
      if (!here(s) || e.source !== window || e.origin !== origin || !e.isTrusted ||
          e.data?.type !== 'crisp:inbound-port' || e.data.nonce !== s.key || e.data.room !== s.room ||
          e.ports?.length !== 1 || !(e.ports[0] instanceof MessagePort)) return;
      window.removeEventListener('message', s.bind); // single-use window rendezvous
      s.page = e.ports[0];
      try {
        s.page.onmessageerror = s.page.onclose = () => end(s);
        s.page.onmessage = msg => pageData(s,msg);
        s.engine = rt.connect({name:'crisp-inbound-v1:'+key});
        s.engine.onMessage.addListener(m => engineData(s,m));
        s.engine.onDisconnect.addListener(() => end(s));
      } catch { end(s); }
    };
    window.addEventListener('message',s.bind);
    s.expiry = setTimeout(() => { if (!s.ready) end(s); }, startupMs);
    s.tick = setInterval(() => {
      if (!here(s) || !s.ready) return;
      const n = now();
      // Only a functioning MAIN renews the engine's capture lease. During a timer
      // stall we never manufacture catch-up beats or replay old audio.
      if (s.sources !== null && n - s.pageSeen < 2500 && n - s.sentState >= 50) {
        try { state(s); } catch { end(s); }
      }
    }, 1000);
    return true;
  }
  function control(m, sender, reply) {
    if (!active() || sender?.id !== id || sender.tab || sender.documentId || (sender.url && sender.url !== worker)) return;
    if (m?.type !== 'crisp:inbound-arm' && m?.type !== 'crisp:inbound-disarm') return;
    if (typeof m.room !== 'string' || typeof m.key !== 'string' || !uuid.test(m.key) || roomOf() !== m.room) {
      if (session) here(session);
      reply({ok:false}); return;
    }
    if (m.type === 'crisp:inbound-arm') reply({ok:arm(m.room,m.key)});
    else {
      const match = !!session && session.key === m.key && session.room === m.room;
      if (match) end(session);
      reply({ok:match});
    }
  }
  const leave = e => { if (e.isTrusted) end(session); };
  const moved = () => { if (session) here(session); };
  window.addEventListener('pagehide',leave);
  window.navigation?.addEventListener('currententrychange',moved);
  rt.onMessage.addListener(control);
  globalThis[slot] = {active, retire() {
    dead = true; end(session);
    window.removeEventListener('pagehide',leave);
    window.navigation?.removeEventListener('currententrychange',moved);
    try { rt.onMessage.removeListener(control); } catch {}
  }};
})();
