import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFile} from 'node:fs/promises';
import {inboundPorts,makeInboundSource} from '../inbound-source.js';
import {target,key,clock,peer,pcm} from './inbound-fixtures.mjs';
function fixture(){const time=clock(),ports=inboundPorts({id:'fixture'},time),events=[];return {time,ports,events,begin:(m=target)=>ports.begin(m,{onFault:()=>events.push('fault'),onState:s=>events.push(s),onPCM:a=>events.push(a[0])})};}
test('requires private key and authenticated Meet top frame in this exact room and tab; no replacement while armed',()=>{
 const f=fixture(), l=f.begin();
 for(const [sender,k] of [[{id:'foreign'}],[{frameId:1}],[{tab:{id:9}}],[{tab:null}],[{url:'https://meet.google.com/abc-defg-cat'}],[{url:'https://meet.google.com.evil.test/abc-defg-hij'}],[{url:'https://meet.google.com/abc-defg-hij/extras'}],[{url:'https://fake.app/?https://meet.google.com/abc-defg-hij'}],[{},key.replace('1','2')],[{},'x']]){
  const p=peer(sender,k);f.ports.connect(p);assert(p.closed);assert.deepEqual(p.msgs,[]);
 }
 const p=peer();f.ports.connect(p);assert.deepEqual(p.msgs,[{type:'armed'}]);const d=peer();f.ports.connect(d);assert(d.closed);
 l.close();assert(p.closed);assert.deepEqual(f.events,[]);l.release();
});
test('early port times out at 5s, all pre-arm frames discarded, non-inbound modes never arm',async()=>{
 const f=fixture(),old=peer();f.ports.connect(old);old.onMessage.emit(pcm());f.time.advance(5000);assert(old.closed);
 const p=peer();f.ports.connect(p);p.onMessage.emit({type:'state',sources:1});p.onMessage.emit(pcm());assert.deepEqual(f.events,[]);
 f.time.advance(4999);const l=f.begin();assert.deepEqual(p.msgs,[{type:'armed'}]);p.onMessage.emit({type:'state',sources:0});assert(await l.ready);assert.deepEqual(f.events,[0]);l.release();
 for(const mode of [undefined,'tab','desktop']){const early=peer();f.ports.connect(early);const reg=f.begin({...target,mode});assert(early.closed);const late=peer();f.ports.connect(late);assert(late.closed);reg.release();}
});
test('zero sources stays healthy via heartbeat, positive count requires timely valid PCM even with state heartbeats',()=>{
 const f=fixture(),l=f.begin(),p=peer();f.ports.connect(p);
 for(let i=0;i<15;i++){p.onMessage.emit({type:'state',sources:0});f.time.advance(900);}assert(!p.closed);assert.equal(p.msgs.filter(x=>x.type==='pong').length,15);
 p.onMessage.emit({type:'state',sources:2});p.onMessage.emit(pcm());assert.deepEqual(f.events,[0,2,0.25]);assert.equal(p.msgs.at(-1).type,'ack');
 for(let i=0;i<5;i++){p.onMessage.emit({type:'state',sources:2});f.time.advance(1000);}assert(p.closed);assert.deepEqual(f.events,[0,2,0.25,'fault']);l.release();
});
test('bad frames or disconnect fail closed; an unavailable relay never becomes a valid solo call',async()=>{
 for(const bad of [{type:'state',sources:-1},{type:'state',sources:65},{type:'pcm',data:'AA=='},{type:'pcm',data:'!'.repeat(21848)},pcm(NaN),{type:'alien'}]){
  const f=fixture(),l=f.begin(),p=peer();f.ports.connect(p);p.onMessage.emit({type:'state',sources:1});p.onMessage.emit(bad);assert(p.closed);assert.deepEqual(f.events,[1,'fault']);l.release();
 }
 for(const type of ['missing','never-ready','no-heartbeat','pcm-before-state','pcm-while-zero','disconnect']){
  const f=fixture(),l=f.begin(),p=peer();if(type!=='missing') f.ports.connect(p);
  if(type==='no-heartbeat'||type==='pcm-while-zero')p.onMessage.emit({type:'state',sources:0});
  if(type.startsWith('pcm-'))p.onMessage.emit(pcm());else if(type==='disconnect')p.disconnect();else f.time.advance(5000);
  assert.equal(f.events.at(-1),'fault');assert.equal(await l.ready,type==='no-heartbeat'||type==='pcm-while-zero');l.release();
 }
});
test('render FIFO emits silence on underrun, evicts oldest samples on overflow, preserves partial chunks and clears cleanly',async()=>{
 let C; const src=await readFile(new URL('../dsp/inbound-fifo.js',import.meta.url),'utf8');
 runInNewContext(src,{Float32Array,AudioWorkletProcessor:class{port={postMessage(){}}},registerProcessor:(name,cls)=>{assert.equal(name,'crisp-inbound-fifo');C=cls;}});
 const w=new C(),push=n=>w.port.onmessage({data:new Float32Array(4096).fill(n)}),render=n=>{const out=new Float32Array(n).fill(99);assert(w.process([],[[out]]));return out;};
 assert(render(128).every(x=>x===0));for(let i=1;i<=4;i++)push(i);
 assert.equal(w.used,4096*3);assert(render(100).every(x=>x===2));assert(render(3996).every(x=>x===2));
 assert(render(4096).every(x=>x===3));const tail=render(4200);assert(tail.subarray(0,4096).every(x=>x===4));assert(tail.subarray(4096).every(x=>x===0));
 push(5);w.port.onmessage({data:'clear'});assert(render(128).every(x=>x===0));
});
test('main-to-worklet transport caps outstanding blocks and never accepts input after cleanup',async()=>{
 let loaded,closed=false;const messages=[],ctx={sampleRate:48000,audioWorklet:{addModule:async p=>{loaded=p;}}};
 class Node{constructor(context,name,options){assert.equal(context,ctx);assert.equal(name,'crisp-inbound-fifo');assert.equal(options.numberOfInputs,0);assert.deepEqual(options.outputChannelCount,[1]);this.port={postMessage:(v,transfer)=>messages.push([v,transfer]),close(){closed=true;}};}disconnect(){}}
 const source=await makeInboundSource(ctx,{getURL:p=>p},()=>{},Node), samples=new Float32Array(4096);
 assert.equal(loaded,'dsp/inbound-fifo.js');for(let i=0;i<50;i++)source.push(samples);assert.equal(messages.length,3);assert.deepEqual(messages[0][1],[samples.buffer]);source.node.port.onmessage({data:'ack'});source.push(samples);assert.equal(messages.length,4);
 source.clear();assert.deepEqual(messages[4],['clear',undefined]);source.close();source.push(samples);assert.equal(messages.length,5);assert(closed);
});

test('startup timeout has a distinct privacy-safe diagnostic from loss after a healthy zero-source report',()=>{
 for(const attached of [false,true]){const time=clock(),ports=inboundPorts({id:'fixture'},time),errors=[];
 const live=ports.begin(target,{onPCM(){},onState(){},onFault:m=>errors.push(m)});
 if(attached){const p=peer();ports.connect(p);p.onMessage.emit({type:'state',sources:0});}time.advance(5000);
 assert.deepEqual(errors,[attached?'Meet audio relay unavailable. Start recording again in this call.':'Meet audio relay handshake timed out.']);live.release();}
});

test('remote-only broker has no self-state/PCM lane; unknown messages cannot become recording input',()=>{
 for(const m of [{type:'self-state',on:true},{...pcm(),type:'self-pcm'}]){
  const f=fixture(),l=f.begin(),p=peer();f.ports.connect(p);p.onMessage.emit({type:'state',sources:1});p.onMessage.emit(m);
  assert(p.closed);assert.deepEqual(f.events,[1,'fault']);l.release();
 }
});
