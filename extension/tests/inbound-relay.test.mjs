// Real isolated script in a VM. Fake only browser events/clock/ports; no live Meet,
// credentials, microphone, capture, browser storage, playback, or network needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs/promises';
import {inboundPorts} from '../inbound-source.js';
const src = await fs.readFile(new URL('../inbound-relay.js',import.meta.url),'utf8');
const origin = 'https://meet.google.com', room = 'abc-defg-hij', other = 'xyz-efgh-abc', key = '67278033-c4ec-4205-9943-bc31e2c43f3b';
const key2 = key.replace(/^6/,'7'), worker = {id:'fixture',url:'chrome-extension://fixture/worker.js'};
class Events {
  events = new Map();
  addEventListener(type, cb) { if (!this.events.has(type)) this.events.set(type,new Set()); this.events.get(type).add(cb); }
  removeEventListener(type, cb) { this.events.get(type)?.delete(cb); }
  emit(type, e) { for (const cb of [...(this.events.get(type)||[])]) cb(e); }
}
class PagePort {
  sent = []; closed = false;
  postMessage(m) { assert(!this.closed); this.sent.push({...m}); }
  send(data,ports=[]) { this.onmessage?.({data,ports}); }
  close() { this.closed = true; }
}
const event = () => { const fns = new Set();return {addListener:fn=>fns.add(fn),removeListener:fn=>fns.delete(fn),emit:(...a)=>{ for(const fn of fns) fn(...a); },size:()=>fns.size}; };
function fixture(url=origin+'/'+room,frame=false) {
  let t = 0, serial = 0;
  const timers = new Map();
  const schedule = (f,ms,repeat=false) => { const k = ++serial; timers.set(k,{f,t:t+ms,ms,repeat}); return k; };
  const w = new Events(), location = new URL(url); w.top = frame ? {} : w; w.navigation = new Events();
  const engines = [], rt = {id:'fixture',getURL:k=>'chrome-extension://fixture/'+k,onMessage:event(),connect({name}) {
    const p = {name,sent:[],closed:false,onMessage:event(),onDisconnect:event(),postMessage(m){assert(!p.closed);p.sent.push({...m});},disconnect(){p.closed=true;}};
    engines.push(p);return p;
  }};
  const ctx=vm.createContext({window:w,chrome:{runtime:rt},location,performance:{now:()=>t},Float32Array,ArrayBuffer,Uint8Array,MessagePort:PagePort,btoa,
    setTimeout:schedule,setInterval:(f,ms)=>schedule(f,ms,true),clearTimeout:k=>timers.delete(k),clearInterval:k=>timers.delete(k)});
  const inject=()=>vm.runInContext(src,ctx); inject();
  const rpc=(type='arm',fields={},sender=worker)=>{let r;rt.onMessage.emit({type:'crisp:inbound-'+type,room,key,...fields},sender,x=>{r={...x};});return r;};
  const page = new PagePort();
  const hand=(fields={},opts={})=>w.emit('message',{source:w,origin,isTrusted:true,data:{type:'crisp:inbound-port',room,nonce:key,...fields},ports:[page],...opts});
  function ready(count=0) { assert.deepEqual(rpc(),{ok:true});hand();const p=engines.at(-1);p.onMessage.emit({type:'armed'});page.send({type:'sources',count});return p; }
  function advance(ms) {const to=t+ms;while(true){const next=[...timers].sort((a,b)=>a[1].t-b[1].t)[0];if(!next||next[1].t>to)break;
    const [id,timer]=next;t=timer.t;if(timer.repeat)timer.t+=timer.ms;else timers.delete(id);timer.f();}t=to;}
  return {w,rt,inject,location,rpc,hand,page,engines,ready,advance,timers,jump:ms=>{t+=ms;}};
}
const pcm = ()=>({type:'pcm',samples:new Float32Array(4096)});

test('no unsolicited listener, audio, or connection; only the current exact Meet room, top frame, worker and valid UUID may arm',()=>{
  for(const [url,frame] of [[origin+'/'+room,true],['https://meet.google.com.example/'+room,false],[origin+'/',false],['https://user@meet.google.com/'+room,false],[origin+'/'+room+'/nested',false]]) {
    const f=fixture(url,frame);assert.notEqual(f.rpc()?.ok,true);f.hand();assert.equal(f.engines.length,0);
  }
  const f=fixture(origin+'/'+room+'/?authuser=1#fragment');f.hand();assert.equal(f.engines.length,0);assert.equal(f.timers.size,0);
  for(const s of [{...worker,id:'foreign'},{...worker,url:'chrome-extension://fixture/options.html'},{...worker,tab:{id:5}},{...worker,documentId:'doc'}]) assert.equal(f.rpc('arm',{},s),undefined);
  for(const fields of [{room:other},{room:null},{key:'guess'},{key:'g'.repeat(36)}]) assert.deepEqual(f.rpc('arm',fields),{ok:false});
  assert.deepEqual(f.rpc('arm',{}, {id:'fixture'}),{ok:true});f.inject();assert.equal(f.rt.onMessage.size(),1);
  assert.deepEqual(f.rpc(),{ok:true});assert.deepEqual(f.rpc('arm',{key:key2}),{ok:false});
});
test('one trusted same-window/origin rendezvous, exact nonce/room and one real transferred port; no traffic before engine authentication',()=>{
  const f=fixture();f.rpc();
  for(const opts of [{isTrusted:false},{source:{}},{origin:'https://example.test'},{ports:[]},{ports:[{}]},{ports:[f.page,f.page]}]) f.hand({},opts);
  for(const fields of [{type:'pcm'},{nonce:key2},{room:other}]) f.hand(fields);
  assert.equal(f.engines.length,0);f.hand();f.hand();assert.equal(f.engines.length,1);
  const e=f.engines[0];assert.equal(e.name,'crisp-inbound-v1:'+key);assert.deepEqual(e.sent,[]);assert.deepEqual(f.page.sent,[]);
  f.page.send(pcm());assert(e.closed);assert.deepEqual(e.sent,[]);assert.deepEqual(f.page.sent,[{type:'closed'}]);
});
test('authenticated data plane redacts extra fields and arbitrary engine objects; encodes precisely one fixed mono buffer, with end-to-end ACK',()=>{
  const f=fixture();f.rpc();f.hand();const e=f.engines[0];e.onMessage.emit({type:'armed',token:'secret'});
  assert.deepEqual(f.page.sent,[{type:'ready'}]);assert.deepEqual(e.sent,[]); // no false solo session
  f.page.send({type:'sources',count:0,tabId:12});f.page.send({type:'sources',count:1,op:'mic-on'});
  const m=pcm();m.samples[0]=0.5;m.samples[4095]=-0.25;m.token='caller';f.page.send(m);
  assert.deepEqual(e.sent.slice(0,2),[{type:'state',sources:0,takeoverEligible:false},{type:'state',sources:1,takeoverEligible:false}]);
  assert.deepEqual(e.sent[2],{type:'pcm',data:Buffer.from(m.samples.buffer).toString('base64')});assert.equal(e.sent[2].data.length,21848);
  assert.deepEqual(f.page.sent,[{type:'ready'}]);e.onMessage.emit({type:'ack',mic:'secret'});f.page.send({type:'ping'});
  assert.deepEqual(f.page.sent,[{type:'ready'},{type:'ack'},{type:'pong'}]);e.onMessage.emit({type:'microphone',data:'secret'});
  assert.deepEqual(f.page.sent.at(-1),{type:'closed'});assert(e.closed);
});
test('the page cannot authorize playback takeover, even with live sources and an explicit true claim',()=>{
  const f=fixture(),e=f.ready(0);
  for(const [count,takeoverEligible] of [[0,true],[1,'true'],[1,true],[1,undefined],[1,true],[0,true]]) f.page.send({type:'sources',count,takeoverEligible});
  assert.deepEqual(e.sent.map(m=>[m.sources,m.takeoverEligible]),[[0,false],[1,false],[0,false]]);
  f.page.send({type:'sources',count:3,takeoverEligible:true});f.page.send({type:'ping'});f.advance(1000);
  assert.deepEqual(e.sent.at(-1),{type:'state',sources:3,takeoverEligible:false});
});
test('malformed, oversize, nonfinite, silent-source PCM, page controls, and nested ports fail closed without IPC',()=>{
  const malformed=[{type:'pcm',data:'arbitrary'},{type:'pcm',samples:new Uint8Array(4096)},{type:'pcm',samples:new Float32Array(4095)},
    {type:'pcm',samples:new Float32Array(new ArrayBuffer(32768),4,4096)},{type:'sources',count:65},{type:'sources',count:-1},{type:'sources',count:1.5},
    {type:'start'},{type:'error',error:'arbitrary stack trace'}];const nan=pcm();nan.samples[1]=NaN;malformed.push(nan);
  for (const [m,count,ports] of [...malformed.map(m=>[m,1,[]]),[pcm(),0,[]],[pcm(),1,[new PagePort()]]]) {
    const f=fixture(),e=f.ready(count);f.page.send(m,ports);assert(e.closed);assert.equal(e.sent.length,1);assert.deepEqual(f.page.sent.at(-1),{type:'closed'});
  }
});
test('independent realtime budget AND four end-to-end credits; no build-up or unbounded engine queue',()=>{
  for (const ack of [false,true]) {
    const f=fixture(),e=f.ready(1);
    for(let i=0;i<4;i++){f.page.send(pcm());if (ack)e.onMessage.emit({type:'ack'});else f.advance(90);}
    assert(!e.closed);f.page.send(pcm());assert(e.closed);assert.equal(e.sent.filter(x=>x.type==='pcm').length,4);
  }
  const f=fixture(),e=f.ready(1);for(let i=0;i<80;i++){f.page.send(pcm());e.onMessage.emit({type:'ack'});f.advance(85);}
  assert(!e.closed);assert.equal(e.sent.filter(x=>x.type==='pcm').length,80);
});
test('bounded source/ping flood, 10s window/engine rendezvous, and stale timer callbacks cannot reopen a closed relay',()=>{
  for(const withPort of [false,true]){const f=fixture();f.rpc();if(withPort)f.hand();f.advance(10000);f.hand();assert.equal(f.engines.length,+withPort);assert.equal(f.timers.size,0);
    if(withPort){f.engines[0].onMessage.emit({type:'armed'});assert.deepEqual(f.page.sent,[{type:'closed'}]);}}
  const f=fixture(),e=f.ready();for(let i=0;i<50;i++)f.page.send({type:'ping'});assert(e.closed);assert(f.page.sent.length<=26);
  const g=fixture();g.rpc();g.jump(10001);g.hand();assert.equal(g.engines.length,0); // timer throttled
});
test('solo sessions heartbeat with verified MAIN and engine, but neither a frozen page, frozen engine nor stalled ACK can be kept alive',()=>{
  for(const fault of ['page','engine','ack']) {
    const f=fixture(),e=f.ready(fault==='ack'?1:0);
    for(let i=0;i<8;i++){f.page.send({type:'ping'});e.onMessage.emit({type:'pong'});f.advance(1000);}assert(!e.closed);assert(e.sent.filter(m=>m.type==='state').length>=8);
    if(fault==='ack')f.page.send(pcm());
    for(let i=0;i<6;i++) {if(fault!=='page')f.page.send({type:'ping'});if(fault!=='engine')e.onMessage.emit({type:'pong'});f.advance(1000);}
    assert(e.closed);assert.equal(f.timers.size,0);assert.deepEqual(f.page.sent.at(-1),{type:'closed'});
  }
});
test('actual relay and offscreen port broker exchange a real frame, gated by worker start and MAIN readiness',async()=>{
  const f=fixture(),broker=inboundPorts(f.rt), engEndpoint=event(),disconnected=event(), counts=[], audio=[];
  f.rpc();f.hand();const relayEndpoint=f.engines[0];
  relayEndpoint.postMessage=m=>engEndpoint.emit(m);relayEndpoint.disconnect=()=>{relayEndpoint.closed=true;disconnected.emit();};
  const p={name:relayEndpoint.name,sender:{id:'fixture',frameId:0,tab:{id:5},url:origin+'/'+room},onMessage:engEndpoint,onDisconnect:disconnected,
    postMessage:m=>relayEndpoint.onMessage.emit(m),disconnect:()=>relayEndpoint.onDisconnect.emit()};
  broker.connect(p);assert.deepEqual(f.page.sent,[]);
  const link=broker.begin({tabId:5,room,mode:'meet-inbound',streamId:key},{onPCM:x=>audio.push(x),onState:x=>counts.push(x),onFault:assert.fail});
  try {
    assert.deepEqual(f.page.sent,[{type:'ready'}]);assert.deepEqual(counts,[]);
    f.page.send({type:'sources',count:0});assert.equal(await link.ready,true);
    f.page.send({type:'sources',count:2});const m=pcm();m.samples[17]=-0.375;f.page.send(m);
    assert.deepEqual(counts,[0,2]);assert.equal(audio.length,1);assert.deepEqual(audio[0],m.samples);assert.deepEqual(f.page.sent.at(-1),{type:'ack'});
  } finally { link.release(); }
  assert.deepEqual(f.page.sent.at(-1),{type:'closed'});assert(f.page.closed);
});
test('only matching disarm, real pagehide, room departure, lost port/runtime, or explicit page error release both ends',()=>{
  for (const how of ['disarm','hide','nav','room-race','runtime','engine','page','error']) {
    const f=fixture(),e=f.ready(1);f.w.emit('pagehide',{isTrusted:false});
    for(const fields of [{room:other},{key:key2}]) assert.deepEqual(f.rpc('disarm',fields),{ok:false});
    assert(!e.closed);
    if(how==='disarm')assert.deepEqual(f.rpc('disarm'),{ok:true});
    if(how==='hide')f.w.emit('pagehide',{isTrusted:true});
    if(how==='nav'){f.location.pathname='/'+other;f.w.navigation.emit('currententrychange',{});}
    if(how==='room-race'){f.location.pathname='/'+other;f.page.send(pcm());}
    if(how==='runtime'){f.rt.id=undefined;f.advance(1000);}
    if(how==='engine')e.onDisconnect.emit();if(how==='page')f.page.onclose();if(how==='error')f.page.send({type:'error'});
    assert(e.closed,how);assert(f.page.closed,how);assert.equal(f.timers.size,0);assert.deepEqual(f.page.sent.at(-1),{type:'closed'});
    f.page.send(pcm());e.onMessage.emit({type:'ack'});assert.equal(e.sent.filter(x=>x.type==='pcm').length,0);
  }
});

test('even a connected page cannot enable a recorder microphone or pass self PCM',()=>{
 for(const m of [{type:'self-state',on:true},{...pcm(),type:'self-pcm'}]){
  const f=fixture(),e=f.ready(1);f.page.send(m);assert(e.closed);assert.equal(e.sent.length,1);assert.equal(e.sent[0].type,'state');
 }
});
