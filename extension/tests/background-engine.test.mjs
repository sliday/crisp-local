// No Chrome, OS devices or localhost. Exercise the real event-driven engine with
// asynchronous recorder stop/final data and an atomically cloned journal.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEngine, registerEngine, registerOffscreenEngine} from '../background-recorder.js';
import {inboundPorts} from '../inbound-source.js';
import {target,peer,pcm,clock} from './inbound-fixtures.mjs';
const sid = '00000000-0000-4000-8000-000000000001';
const binding = {tabId:8, room:'abc-defg-hij'};
const capturePolicy='meeting-two-sided-v1';
const turn = () => new Promise(ok => setImmediate(ok));
const gate = () => { let open; return {wait:new Promise(r => {open = r;}), open}; };
async function until(check) { for (let i=0; i<100; i++) { if (check()) return; await turn(); } assert.fail('condition not reached'); }
function stream() {
  const t = {kind:'audio', readyState:'live', stop() { this.readyState = 'ended'; }};
  return {getTracks:() => [t], getAudioTracks:() => [t]};
}
function node() { return {dest:[], connect(dst){ this.dest.push(dst); }, disconnect(){this.dest=[];}, port:{postMessage(){}},
  start(){}, stop(){}, offset:{value:1}}; }
function fixture(shared) {
  const f = {rows:shared?.rows || new Map(), chunks:shared?.chunks || [], reqs:[], calls:[], inputs:[], sources:[], recs:[], filters:{me:node(),remote:node()}, events:[]};
  f.runtime = {async sendMessage(m){ f.events.push(m); return m.type === 'crisp:engine-refresh' ? (f.newToken ? {token:f.newToken} : {}) : {}; }};
  const db = {openDB:async()=>{}, sessions:async()=>structuredClone([...f.rows.values()]), putSession:async s=>{ f.rows.set(s.id, structuredClone(s)); },
    async append(s, track, blob){ const seq = s.counts[track]++; if (f.writeGate) await f.writeGate.wait;
      if (f.failOn === track) throw Error('disk full');
      f.chunks.push({id:s.id,track,seq,blob}); await db.putSession(s); },
    firstChunk:async id=>f.chunks.find(c=>c.id === id), ack:async ([id,t,n])=>{
      f.chunks.splice(f.chunks.findIndex(c=>c.id===id && c.track===t && c.seq===n),1); }, removeSession:async id=>{f.rows.delete(id);} };
  class Context {
    currentTime=15; state='running'; destination=node();
    constructor(opts){ assert.equal(opts.sampleRate,48000); f.ctx=this; }
    createMediaStreamSource(stream){const src=node(); f.sources.push({stream,src});return src;}
    createMediaStreamDestination(){const output={stream:stream()};(f.outputs||=[]).push(output);return output;}createConstantSource(){return f.silence=node();}
    async resume(){} async close(){this.state='closed';}
  }
  class Recorder extends EventTarget {
    state='inactive'; started = false;
    constructor(s,opts){super();assert.equal(opts.mimeType,'audio/webm;codecs=opus');f.recs.push(this);}
    start(ms){assert.equal(ms,2000);this.state='recording';this.started=true;}
    chunk(text){this.ondataavailable({data:new Blob([text])});}
    finish(){this.chunk('last');this.dispatchEvent(new Event('stop'));}
    stop(){this.state='inactive';setImmediate(()=>this.finish());}
  }
  const media = {async getUserMedia(opts) {
    const s = stream(); f.inputs.push({opts,s}); assert.equal(opts.video,false);
    if (!opts.audio.mandatory) { if (f.micGate) await f.micGate.wait; if (f.denyMic) throw Error('NotAllowed'); }
    return s;
  }};
  const locks = {request:async (name,options,cb)=>{ assert.equal(name,'crisp-controller'); assert.equal(options.ifAvailable,true); await cb(f.locked ? null : {}); }};
  const request = async (url, opts) => {
    assert.equal(opts.credentials,'omit'); assert.equal(opts.redirect,'error');
    const path = new URL(url).pathname;
    assert.equal(new URL(url).origin,'http://127.0.0.1:47832'); f.reqs.push({url,path,opts});
    if (opts.method === 'PUT' && f.putGate) await f.putGate.wait;
    if (f.offline) throw Error('network');
    if (f.newToken && opts.headers.Authorization !== 'Bearer '+ f.newToken) return {ok:false,status:401};
    f.calls.push({method:opts.method,path,body:opts.body});
    return {ok:true,status:200,json:async()=>({id:sid})};
  };
  f.runtime.id="fixture"; f.clock=clock(); f.ports=inboundPorts(f.runtime,f.clock);
  f.inbound={node:node(),samples:[],clear(){this.samples=[];},push(a){this.samples.push(a);},close(){this.closed=true;}};
  f.engine = createEngine({db,Context,Recorder,media,locks,request,ports:f.ports,inboundSource:async()=>f.inbound,schedule:(fn,delay)=>{f.retry=fn;f.retryDelay=delay;return 1;},runtime:f.runtime,filters:async(ctx,err,backend)=>{f.backend=backend;f.fault=err;return f.filters;}});
  f.call = (op,extra={})=>f.engine({op,...binding,...extra});
  f.raw = (extra={})=>f.call('start',{...target,capturePolicy,includeMic:false,token:'private',...extra});
  f.start = (extra={})=>{const p=f.peer=peer();f.ports.connect(p);const result=f.raw(extra);p.onMessage.emit({type:'state',sources:0});return result;};
  return f;
}
test('only signed two-sided commands with matching capture policy and explicit boolean includeMic can create a session',async()=>{
 const f=fixture();assert.equal((await f.call('status')).capturePolicy,capturePolicy);
 for(const extra of [{capturePolicy:undefined},{capturePolicy:'old'},{mode:undefined},{mode:'tab'},{mode:'desktop'},{streamId:'one-shot'},{includeMic:undefined},{includeMic:'false'},{includeMic:1}]){
  const denied=await f.raw(extra);assert.equal(denied.phase,'idle');assert.equal(denied.outcome,'error');}
 assert.equal(f.inputs.length+f.reqs.length+f.recs.length,0);
});
test('receiver-only mode (includeMic:false): silence is the only input to self, no mic opened; Stop waits for journal writes once',async()=>{
 const f=fixture();assert.equal((await f.start()).phase,'recording');assert.equal((await f.call('status')).mic,false);assert.equal(f.inputs.length,0);
 assert.deepEqual(f.silence.dest,f.outputs);assert.equal(f.silence.offset.value,0);assert.deepEqual(f.filters.me.dest,[]);assert.deepEqual(f.filters.remote.dest,[f.outputs[1]]);
 assert.deepEqual(f.inbound.node.dest,[f.filters.remote]);assert.deepEqual(f.sources,[]);assert.equal(f.recs.length,2);
 assert.equal((await f.call('stop',{tabId:9})).phase,'recording');f.ctx.currentTime+=7.7;assert.equal((await f.call('status')).elapsed,7);f.writeGate=gate();
 const stopping=f.call('stop');await until(()=>f.ctx.state==='closed');assert.equal((await f.call('status')).phase,'stopping');assert(!f.calls.some(c=>c.path.endsWith('/finish')));
 const too=f.call('stop');f.writeGate.open();const s=await stopping;assert.deepEqual(await too,s);assert.deepEqual(s,{...binding,capturePolicy,phase:'idle',elapsed:7,mic:false,hadAudio:false,outcome:'saved',detail:'Saved, but no mic or remote audio was active.'});
 assert.deepEqual(await f.call('status'),s);assert.equal(f.rows.size+f.chunks.length,0);const finish=f.calls.filter(c=>c.path.endsWith('/finish'));assert.equal(finish.length,1);
 assert.deepEqual(JSON.parse(finish[0].body),{counts:{me:1,remote:1},micWindows:[]});assert(!JSON.stringify([s,...f.events]).includes('private'));
});
test('two-sided mode (includeMic:true): routes mic through Werman filter, tracks micWindows, supports live mic-off, and fails closed on denial',async()=>{
 const denied=fixture();denied.denyMic=true;
 const err=await denied.start({includeMic:true});assert.equal(err.phase,'idle');assert.equal(err.outcome,'error');assert.match(err.detail,/microphone/i);assert.equal(denied.reqs.length,0);
 const f=fixture();const live=await f.start({includeMic:true});assert.equal(live.phase,'recording');assert.equal(live.mic,true);assert.equal(f.inputs.length,1);
 assert.deepEqual(f.filters.me.dest,[f.outputs[0]]);assert.equal(f.sources.length,1);
 f.ctx.currentTime+=4.25;const muted=await f.call('mic-off');assert.equal(muted.mic,false);assert.equal(f.inputs[0].s.getTracks()[0].readyState,'ended');
 f.ctx.currentTime+=2.0;const end=await f.call('stop');assert.equal(end.outcome,'saved');assert.equal(end.hadAudio,true);assert.equal(end.detail,'Recording saved to this Mac.');
 assert.deepEqual(JSON.parse(f.calls.at(-1).body).micWindows,[[0,4.25]]);
});
test('local UI mute/unmute and injected self-state fields cannot add a mic when includeMic is false; receiver count and PCM continue changing',async()=>{
 const f=fixture();await f.start();for(const mic of [true,false,true,false]){
  f.peer.onMessage.emit({type:'state',sources:1,selfOn:mic,includeMic:mic});f.peer.onMessage.emit(pcm());
  assert.equal((await f.call('mic-on',{includeMic:true})).mic,false);assert.equal((await f.call('status')).remoteSources,1);
 }
 assert.equal(f.inbound.samples.length,4);f.peer.onMessage.emit({type:'state',sources:0});assert.equal(f.inbound.samples.length,0);
 assert.equal(f.inputs.length,0);assert.equal((await f.call('stop')).outcome,'saved');assert.deepEqual(JSON.parse(f.calls.at(-1).body).micWindows,[]);
});
test('stop while relay is pending does not touch any device or create a session',async()=>{
 const f=fixture();const start=f.raw();assert.equal((await f.call('status')).phase,'starting');const end=await f.call('stop');assert.equal(end.phase,'idle');assert.equal(end.outcome,'error');assert.deepEqual(await start,end);assert.equal(f.reqs.length+f.inputs.length,0);
});
test('capture lock rejects start before journal or capture',async()=>{const f=fixture();f.locked=true;assert.match((await f.start()).detail,/Another Crisp/);assert.equal(f.reqs.length+f.inputs.length,0);});
test('even an encoder already inactive must acknowledge final data before stop succeeds',async()=>{
 const f=fixture();await f.start();f.recs[0].state='inactive';const stopping=f.call('stop');await turn();assert.equal((await f.call('status')).phase,'stopping');assert(!f.calls.some(c=>c.path.endsWith('/finish')));
 f.recs[0].finish();assert.equal((await stopping).outcome,'saved');
});
test('network outage retains ready row and final chunks; fresh document replays with worker-issued token',async()=>{
  const f=fixture();await f.start();f.offline=true;const end=await f.call('stop');assert.equal(end.outcome,'pending');
  assert(f.events.some(e=>e.type==='crisp:engine-refresh')); assert.equal(f.rows.get(sid).state,'ready');assert.equal(f.chunks.length,2);
  const g=fixture(f);g.newToken='rotated';const saved=await g.call('recover',{token:'old'});assert.equal(saved.outcome,'saved');assert.equal(g.rows.size,0);
  assert.equal(g.chunks.length,0);assert.equal(g.inputs.length,0);assert.equal(g.events.filter(e=>e.type==='crisp:engine-refresh').length,1);
});
test('recovery finalizes abandoned prefix as partial, retains zero-remote rows, never touches live recording',async()=>{
  const f=fixture();const empty=sid.replace(/1$/,'2');
  for(const [id,n] of [[empty,0],[sid,2]])f.rows.set(id,{id,state:'writing',counts:{me:1,remote:n},micWindows:[[0,1]]});
  const z=await f.call('recover',{token:'private'});assert.equal(z.outcome,'error');assert.equal(f.rows.size,1);assert(f.rows.has(empty));
  assert.deepEqual(JSON.parse(f.calls.at(-1).body),{counts:{me:1,remote:2},partial:true,micWindows:[]});
  await f.start();assert.equal((await f.call('recover',{token:'private'})).phase,'recording');assert.equal(f.rows.get(sid).state,'writing');await f.call('stop');
});
test('transaction failure never guesses counts: only the previously committed prefix is finished',async()=>{
  const f=fixture();await f.start();f.recs[1].chunk('remote-prefix');await until(()=>f.rows.get(sid)?.counts.remote===1);
  f.failOn='me';f.recs[0].chunk('lost');await until(()=>f.calls.some(c=>c.path.endsWith('/finish')));
  const payload=JSON.parse(f.calls.at(-1).body);assert.deepEqual(payload,{counts:{me:0,remote:1},micWindows:[],partial:true});
  const end=await f.call('status');assert.equal(end.phase,'idle');assert.match(end.detail,/incomplete/);
});
test('listener only accepts this extension worker, fixed purpose commands and no document/tab senders',async()=>{
  let listener,seen=[];const runtime={id:'fixture',getURL:p=>'chrome-extension://fixture/'+p,onMessage:{addListener:fn=>{listener=fn;}}};
  registerEngine(runtime,async m=>{seen.push(m.op);return {phase:'idle'};});const m={type:'crisp:engine',op:'status'};
  for(const bad of [{id:'foreign'},{id:'fixture',tab:{}},{id:'fixture',documentId:'x'},{id:'fixture',url:'chrome-extension://fixture/options.html'}])
    assert.equal(listener(m,bad,()=>assert.fail()),undefined);
  for(const s of [{id:'fixture'},{id:'fixture',url:runtime.getURL('worker.js')}])await new Promise(ok=>assert.equal(listener(m,s,ok),true));
  assert.deepEqual(seen,['status','status']);assert.equal(listener({...m,op:'mic-on'},{id:'fixture'},()=>assert.fail()),undefined);
});
test('cold recovery of an empty outbox never wakes native helper; pending delivery retries without a new gesture',async()=>{
  const f=fixture();assert.equal((await f.call('recover')).phase,'idle');assert.equal(f.events.length,0);assert.equal(f.reqs.length,0);
  await f.start(); f.offline=true;await f.call('stop');assert.equal(typeof f.retry,'function');assert.equal(f.retryDelay,5000);
  const g=fixture(f);const pending=await g.call('recover');assert.equal(pending.outcome,'pending');assert.equal(pending.tabId,8);assert.equal(pending.room,binding.room);
  assert.deepEqual(g.events.filter(m=>m.type==='crisp:engine-refresh'),[{type:'crisp:engine-refresh'}]);assert.equal(g.reqs.length,0);
  g.newToken='renewed';g.retry();await until(()=>g.rows.size===0);const final=await g.call('status');assert.equal(final.outcome,'saved');assert.equal(final.room,binding.room);assert.equal(g.inputs.length,0);
});
test('final journal commits independently of a stalled earlier HTTP upload',async()=>{
  const f=fixture();await f.start();f.putGate=gate();f.recs[1].chunk('first');
  await until(()=>f.reqs.some(r=>r.opts.method==='PUT'));const stopping=f.call('stop');
  await until(()=>f.rows.get(sid)?.state==='ready');assert.deepEqual(f.rows.get(sid).counts,{me:1,remote:2});
  assert.equal(f.ctx.state,'closed');assert.equal(f.inputs.length,0);
  f.putGate.open();assert.equal((await stopping).outcome,'saved');assert.equal(f.rows.size,0);
});
test('manual tab and query-string document never register; exact offscreen document must be attested before boot',async()=>{
  let registered, granted=false, built=0, checks=0;
  const runtime={id:'fixture',getURL:p=>'chrome-extension://fixture/'+p,onMessage:{addListener:fn=>{registered=fn;}},
    async sendMessage(m){assert.equal(m.type,'crisp:engine-verify');checks++;return {offscreen:granted};}};
  const url=runtime.getURL('background-recorder.html'),build=()=>{built++;return async()=>({phase:'idle'});};
  registerOffscreenEngine({runtime,tabs:{}},url,build);assert.equal(registered,undefined);
  registerOffscreenEngine({runtime},url+'?target=4',build);assert.equal(registered,undefined);
  registerOffscreenEngine({runtime},url,build);const ask=()=>new Promise(ok=>registered({type:'crisp:engine',op:'status'},{id:'fixture'},ok));
  assert.equal((await ask()).outcome,'error');assert.equal(built,0);granted=true;assert.deepEqual(await ask(),{phase:'idle'});
  await ask();assert.equal(built,1);assert.equal(checks,2);
});
test('orphaned journal is marked partial even offline and remains visibly partial after retry',async()=>{
  const f=fixture();f.rows.set(sid,{...binding,id:sid,state:'writing',counts:{me:0,remote:1},micWindows:[[0,1]]});
  const p=await f.call('recover');assert.equal(p.outcome,'pending');assert.equal(f.rows.get(sid).state,'ready');assert.equal(f.rows.get(sid).partial,true);
  f.newToken='renewed';f.retry();await until(()=>f.rows.size===0);const s=await f.call('status');assert.equal(s.outcome,'saved');assert.match(s.detail,/incomplete recording/);
});
test('relay loss salvages both saved prefixes as partial; absent relay cannot start',async()=>{
 const f=fixture();let start=f.raw();f.clock.advance(5000);let r=await start;assert.equal(r.outcome,'error');assert.match(r.detail,/relay/);assert.equal(f.inputs.length+f.reqs.length,0);
 start=f.start();await start;f.peer.disconnect();await until(()=>f.calls.some(c=>c.path.endsWith('/finish')));assert.equal(f.ctx.state,'closed');assert.equal(JSON.parse(f.calls.at(-1).body).partial,true);assert.match((await f.call('status')).detail,/incomplete/);assert.equal(f.inputs.length,0);
});

test('mid-call mic track end (device switch) re-acquires default mic with echoCancellation + AGC and keeps recording active',async()=>{
 const f=fixture();
 const started=await f.start({includeMic:true});
 assert.equal(started.phase,'recording'); assert.equal(started.mic,true); assert.equal(f.inputs.length,1);
 const firstTrack=f.inputs[0].s.getAudioTracks()[0];
 assert.equal(typeof firstTrack.onended,'function');
 // Simulate Bluetooth/headset disconnect ending the first mic track mid-call.
 firstTrack.readyState='ended';
 firstTrack.onended();
 await until(()=>f.inputs.length===2 && f.sources.length===2);
 assert.deepEqual(f.inputs[1].opts.audio,{echoCancellation:true,noiseSuppression:false,autoGainControl:true});
 assert.equal((await f.call('status')).mic,true);
 assert.deepEqual(f.sources[1].src.dest,[f.filters.me]);
 // If a second switch occurs within 2s anti-loop guard, falls back safely to muting mic rather than looping.
 const secondTrack=f.inputs[1].s.getAudioTracks()[0];
 secondTrack.readyState='ended';
 secondTrack.onended();
 assert.equal((await f.call('status')).mic,false);
 assert.equal((await f.call('stop')).outcome,'saved');
});
