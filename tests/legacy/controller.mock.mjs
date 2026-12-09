// No Chrome, OS mic, real tab, account, localhost service, or meeting data. Fake
// IndexedDB is a dev-only dependency passed by absolute path in FAKE_IDB_MODULE.
import fs from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url),
  fake = require(process.env.FAKE_IDB_MODULE || "fake-indexeddb");
Object.assign(globalThis, {
  indexedDB: fake.indexedDB,
  IDBKeyRange: fake.IDBKeyRange,
});
let controlHandler, connects=0, bridgeOnline=false, removed=false;
const nodes = new Map();
const $ = (id) => {
  if (!nodes.has(id))
    nodes.set(id, {
      value: "",
      checked: id==='consent' && /<input\b[^>]*id="consent"[^>]*\bchecked\b/.test(fs.readFileSync(new URL('./recorder.html',import.meta.url),'utf8')),
      disabled: false,
      textContent: "",
      classList: { toggle() {} },
    });
  return nodes.get(id);
};
Object.assign(globalThis, {
  location: { href: "chrome-extension://fixture/recorder.html?tab=7" },
  document: { getElementById: $ },
  window: { addEventListener() {} },
  chrome: {
    runtime: {
      id:"fixture",onMessage:{addListener:fn=>{controlHandler=fn;}},
      async sendNativeMessage(name,m){assert.equal(name,'app.crisp_local.bridge');assert.deepEqual(m,{op:'connect'});connects++;if(!bridgeOnline)throw Error('offline');return {token:'test-only'};},
      getURL:p=>"chrome-extension://fixture/"+p,
      async sendMessage(m) {
        return m.type === "stream" ? { id: "tab-source" } : {};
      },
    },
    tabs: { onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
    storage: {
      local: {
        async remove(k){assert.equal(k,'token');removed=true;},
      },
    },
  },
});
let ctx,
  seq = 0;
const mics = [];
class Stream {
  constructor() {
    this.track = {
      readyState: "live",
      stop() {
        this.readyState = "ended";
      },
    };
  }
  getTracks() {
    return [this.track];
  }
  getAudioTracks() {
    return [this.track];
  }
}
Object.defineProperty(globalThis, "navigator", {
  value: {
    locks: { request: (key, options, cb) => cb({ name: key }) },
    mediaDevices: {
      async getUserMedia(constraints) {
        const s = new Stream();
        if (!constraints.audio?.mandatory) mics.push(s);
        return s;
      },
    },
  },
});
class AC {
  constructor() {
    this.sampleRate=48000;this.audioWorklet={addModule:async()=>{}};ctx = this;
    this.currentTime = 20;
    this.state = "running";
    this.destination = { speaker: true };
  }
  resume() {}
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
  createMediaStreamSource(stream) {
    return {
      connect(to) {
        if (mics.includes(stream) && to.speaker)
          throw Error("Mic fed to speakers!");
      },
      disconnect() {},
    };
  }
  createAnalyser() {
    return {
      getFloatTimeDomainData(samples) {
        samples.fill(0);
      },
      connect() {},
    };
  }
  createMediaStreamDestination() {
    return { stream: new Stream() };
  }
  createConstantSource() {
    return { offset: { value: 0 }, connect() {}, start() {}, stop() {} };
  }
}
class MR extends EventTarget {
  constructor(stream, opts) {
    super();
    assert.equal(opts.mimeType, "audio/webm;codecs=opus");
    this.state = "inactive";
    this.idx = seq++;
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    queueMicrotask(() => {
      this.ondataavailable({ data: new Blob([`track-${this.idx}`]) });
      this.dispatchEvent(new Event("stop"));
    });
  }
}
class MockNoiseNode {constructor(){this.port={postMessage(){}};this.targets=[];queueMicrotask(()=>this.port.onmessage({data:'ready'}));} connect(x){this.targets.push(x);}disconnect(){}}
Object.assign(globalThis, { AudioContext: AC, MediaRecorder: MR,AudioWorkletNode:MockNoiseNode });
const sent = [],
  sid = "00000000-0000-4000-8000-000000000001";
let allowNetwork = true;
globalThis.fetch = async (url, opts) => {
  if(url==='chrome-extension://fixture/dsp/werman.wasm'){return new Response(fs.readFileSync(new URL('../../extension/dsp/werman.wasm',import.meta.url)));}
  if (!allowNetwork) throw Error("simulated outage");
  assert.match(url, /^http:\/\/127\.0\.0\.1:47832\/sessions/);
  assert.match(opts.headers.Authorization, /^Bearer test-only$/);
  assert.equal(opts.redirect, "error");
  sent.push([opts.method, url, opts.body]);
  return { ok: true, json: async () => ({ id: sid }) };
};
let timer;
globalThis.setInterval = (fn) => {
  timer = fn;
};
const until = async (fn) => {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw Error("Timeout waiting for fixture state");
};
await import("./recorder.js");
await until(() => !!timer);
const store = await import("../../extension/store.js");
assert.equal(removed,true);assert.equal(connects,1);assert.equal($("start").disabled,true);assert.match($("status").textContent,/Retrying/);bridgeOnline=true;timer();await until(()=>!$("start").disabled);assert.equal(connects,2);
assert.equal($("consent").checked,true);assert.equal($("start").disabled,false);assert.equal(mics.length,0);assert.equal(sent.length,0);
$("consent").checked=false;$("consent").onchange();assert.equal($("start").disabled,true);await $("start").onclick();assert.equal(sent.length,0);
$("consent").checked = true;
$("consent").onchange();
assert.equal($("start").disabled, false);
await $("start").onclick();
assert.equal($("stop").disabled, false);
assert.equal(mics.length, 0);
ctx.currentTime = 22;
await $("mic").onclick();
assert.equal(mics.length, 1);
ctx.currentTime = 25;
const control=(op,sender,target=7)=>{let response;controlHandler({type:'crisp:controller-read-control',op,target},sender,r=>response=r);return response;};
const worker={id:'fixture',url:'chrome-extension://fixture/worker.js'};
assert.equal(control('mic-off',{...worker,tab:{id:7}}),undefined);assert.equal(control('mic-off',worker,8),undefined);assert.equal(control('start',worker),undefined);assert.equal(control('mic-on',worker),undefined);
assert.equal(control('status',worker).mic,true);assert.equal(control('mic-off',worker).mic,false);
assert.equal(mics[0].track.readyState, "ended");
assert.equal($("mic").textContent, "Turn my recorder mic ON");
ctx.currentTime = 28;
allowNetwork = false;
assert.equal(control('stop',worker).phase,'stopping');
await until(async () => (await store.sessions())[0]?.state === "ready");
const ready = (await store.sessions())[0];
assert.deepEqual(ready.micWindows, [[2, 5]]);
assert.deepEqual(ready.counts, { me: 1, remote: 1 });
assert.equal($("consent").checked, true);assert.equal($("includeMic").checked,false);
assert.equal(sent.filter((i) => i[1].endsWith("/finish")).length, 0);
assert.equal((await store.firstChunk(sid)).track, "me");
allowNetwork = true;
timer();
await until(async () => (await store.sessions()).length === 0);
const [done] = sent.filter((i) => i[1].endsWith("/finish"));
assert.deepEqual(JSON.parse(done[2]), {
  counts: { me: 1, remote: 1 },
  micWindows: [[2, 5]],
});
assert.equal(sent.filter((i) => i[0] === "PUT").length, 2);
// Abandoned session's known windows are not trusted. Recover must mark partial.
await store.putSession({
  id: sid,
  title: "crash",
  state: "writing",
  counts: { me: 1, remote: 1 },
  micWindows: [[0, 2]],
});
await $("retry").onclick();
await until(async () => (await store.sessions()).length === 0);
const last = sent.filter((i) => i[1].endsWith("/finish")).at(-1);
assert.deepEqual(JSON.parse(last[2]), {
  counts: { me: 1, remote: 1 },
  micWindows: [],
  partial: true,
});
console.log(
  "PASS mock controller: explicit consent, independent mic boundaries, no self-playback, both final blobs, durable outage/retry, partial crash recovery.",
);
