// Exercise the actual static MAIN script. No browser, network, Meet session or
// media devices. Native signature verification and MessagePort buffer transfer;
// only WebRTC/WebAudio and the navigation/clock environment are simulated.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {webcrypto,randomUUID} from 'node:crypto';
import {MessageChannel} from 'node:worker_threads';
const room='abc-defg-hij', origin='https://meet.google.com';
const code = await readFile(new URL('../meet-inbound.js',import.meta.url),'utf8');
const pair = await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const jwk = Object.freeze(await webcrypto.subtle.exportKey('jwk',pair.publicKey));
const turn = () => new Promise(ok=>setImmediate(ok));
async function until(check) { for(let i=0;i<200;i++) {if(check())return; await turn();} assert.fail('event did not arrive'); }
async function sign(key,call=room,expires=Date.now()+29500) {
  const data = new TextEncoder().encode(`crisp-inbound-v1:${call}:${key}:${expires}`);
  return {expires,signature:Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,data)).toString('base64url')};
}
function fixture(t, options={}) {
  const f = {contexts:[],nodes:[],handoffs:[],packets:[],ports:[],reads:0,forbidden:0,clock:0,timers:new Map(),timeout:new Map()};
  function deny() { ++f.forbidden; throw Error('forbidden media/network access'); }
  class PC extends EventTarget {
    static generateCertificate() {return 'native-static';}
    connectionState='new'; signalingState='stable'; receivers=[];
    getReceivers() { ++f.reads; return this.receivers; }
    getTransceivers() {
      // Receiver-side capture may inspect the receive direction but never even
      // dereference the sender, regardless of Meet's UI or sender parameters.
      return [...this.receivers.map(receiver=>({receiver,currentDirection:receiver.dir,get sender(){ return deny(); }})),...(this.localLines||[])];
    }
    getSenders() {return deny();}
    receive(track,dir='recvonly') {const receiver={track,dir}; this.receivers.push(receiver); this.dispatchEvent(new Event('track'));return receiver;}
  }
  class Track extends EventTarget {
    constructor(kind='audio') {super(); this.kind=kind;this.readyState='live';this.enabled=true;}
    stop(){return deny();}
  }
  class Stream {constructor(tracks){this.tracks=tracks;assert.equal(tracks.length,1);}}
  class Context {
    state=options.suspended?'suspended':'running'; sampleRate=48000; destination={};
    constructor(opts){f.contexts.push(this);assert.equal(opts.sampleRate,48000);assert.equal(opts.sinkId.type,'none');}
    createMediaStreamSource(stream){const n={track:stream.tracks[0],connect(to){this.to=to;},disconnect(){this.to=null;}};f.nodes.push(n);return n;}
    createScriptProcessor(frames,inputs,outputs){assert.equal(frames,4096);assert.equal(inputs,1);assert.equal(outputs,1);
      return this.tap={connect(to){this.to=to;},disconnect(){this.to=null;}};}
    resume(){return new Promise(r=>{f.unblock=()=>{if(this.state!=='closed')this.state='running';r();};});}
    async close(){this.state='closed';}
  }
  let id=0;
  const events=new EventTarget(), navigation=new EventTarget();
  const document={readyState:options.late?'complete':'loading',head:options.parserStarted?{}:null,body:null,scripts:[]};
  const g={location:{origin:options.origin??origin,pathname:`/${room}`},document,crypto:webcrypto,atob,TextEncoder,performance:{now:()=>f.clock},
    RTCPeerConnection:PC,webkitRTCPeerConnection:PC,MessageChannel,AudioContext:Context,MediaStream:Stream,
    navigator:{mediaDevices:{getUserMedia:deny,getDisplayMedia:deny}},fetch:deny,XMLHttpRequest:deny,WebSocket:deny,
    addEventListener:events.addEventListener.bind(events),navigation,
    setInterval(fn,ms){f.timers.set(++id,{fn,ms});return id;},clearInterval(i){f.timers.delete(i);},
    setTimeout(fn,ms){f.timeout.set(++id,{fn,ms});return id;},clearTimeout(i){f.timeout.delete(i);},
    postMessage(data,target,ports){assert.equal(target,origin);assert.equal(ports.length,1);
      f.handoffs.push(data);const port=ports[0];f.ports.push(port);port.onmessage=e=>f.packets.push(e.data);}};
  g.window=g;g.top=options.child?{}:g;
  if(!options.noKey)Object.defineProperty(g,'__crispMeetAuthorityV1',{value:jwk,writable:!!options.writable});
  const context=vm.createContext(g);vm.runInContext(code,context);
  f.api=g.__crispMeetInboundV1; f.g=g; f.PC=PC; f.Track=Track; f.events=events;f.navigation=navigation;
  f.seek=n=>{f.clock=n;for(const {fn} of [...f.timers.values()])fn();};
  f.start=async()=>{f.key=randomUUID();f.proof=await sign(f.key);return f.api.start(f.key,room,f.proof);};
  f.ready=async(count)=>{f.ports.at(-1).postMessage({type:'ready'});await until(()=>f.packets.some(m=>m.type==='sources'&&m.count===count));};
  f.audio=(samples=new Float32Array(4096),playbackTime)=>{f.contexts.at(-1).tap.onaudioprocess?.({playbackTime,inputBuffer:{length:samples.length,numberOfChannels:1,sampleRate:48000,getChannelData:()=>samples}});};
  t.after(()=>{if(f.api && f.key)f.api.stop(f.key);for(const port of f.ports)port.close();assert.equal(f.forbidden,0);});return f;
}
test('cold observer preserves native type/static members/subclasses and never reads tracks on registration or a page event',async t=>{
  const f=fixture(t), W=f.g.RTCPeerConnection, pc=new W();class Sub extends W {}const sub=new Sub();
  assert.equal(sub.constructor,Sub);assert(sub instanceof W && sub instanceof f.PC);assert.equal(pc.constructor,W);
  assert.equal(W.prototype,f.PC.prototype);assert.equal(W,f.g.webkitRTCPeerConnection);assert.equal(W.generateCertificate(),'native-static');
  pc.receive(new f.Track());f.events.dispatchEvent(new MessageEvent('message',{data:{type:'start',nonce:randomUUID(),room}}));
  assert.equal(f.reads,0);assert.equal(f.contexts.length,0);assert.equal(f.handoffs.length,0);assert.equal(f.timers.size,0);
});
test('reject late loading, missing/replaceable authority, wrong origin and iframe',async t=>{
  for(const [options,error] of [[{late:true},'observer-late'],[{parserStarted:true},'observer-late'],[{noKey:true},'authority-unavailable'],[{writable:true},'authority-unavailable']]){
    const f=fixture(t,options);assert.equal(f.g.RTCPeerConnection,f.PC);assert.equal((await f.start()).error,error);assert.equal(f.contexts.length,0);
  }
  for(const options of [{origin:'https://example.com'},{child:true}]){const f=fixture(t,options);assert.equal(f.api,undefined);}
});
test('bind signatory, room, nonce and 30-second window; consume proof even if relay never arms',async t=>{
  const f=fixture(t), key=randomUUID();const auth=await sign(key);
  for(const [nonce,call,proof] of [[key,room,null],[key,room,{...auth,signature:'A'.repeat(86)}],
    [randomUUID(),room,auth],[key,'xyz-aaaa-bbb',auth],[key,room,await sign(key,room,Date.now()-1)],
    [key,room,await sign(key,room,Date.now()+60000)],[key,room,await sign(key,'xyz-aaaa-bbb')]]){
    assert.equal((await f.api.start(nonce,call,proof)).ok,false);
  }
  assert.equal(f.handoffs.length,0);const r=await f.api.start(key,room,auth);assert.equal(r.phase,'awaiting-relay');
  assert.equal(f.handoffs.length,1);assert.deepEqual({...f.handoffs[0]},{type:'crisp:inbound-port',nonce:key,room});
  assert.equal(f.reads,0);assert.equal(f.contexts.length,0);assert.equal(f.api.stop(randomUUID()).ok,false);
  for(const {fn} of f.timeout.values())fn();assert.equal(f.timers.size,0);assert.equal((await f.api.start(key,room,auth)).error,'invalid-proof');
});
test('remote negotiated live audio only, deduplicated and updated on track/end/closed/direction changes; no local mutations',async t=>{
  const f=fixture(t), a=new f.g.RTCPeerConnection(),b=new f.g.RTCPeerConnection();
  const audio=new f.Track(),next=new f.Track(),vid=new f.Track('video');const ended=new f.Track();ended.readyState='ended';
  a.receive(audio);b.receive(audio);b.receive(vid);b.receive(ended);const unused=b.receive(next,'sendonly');
  assert.equal((await f.start()).ok,true);assert.equal(f.reads,0);await f.ready(1);
  assert.equal(f.nodes.length,1);assert.equal(f.nodes[0].track,audio);assert.equal(f.nodes[0].to,f.contexts[0].tap);
  const spoof=new Event('track');spoof.track=vid;b.dispatchEvent(spoof);assert.equal(f.nodes.length,1);
  unused.dir='sendrecv';f.seek(1000);await until(()=>f.packets.some(m=>m.count===2));assert.equal(f.nodes[1].track,next);
  next.readyState='ended';next.dispatchEvent(new Event('ended'));assert.equal(f.nodes[1].to,null);
  a.connectionState='closed';a.dispatchEvent(new Event('connectionstatechange'));assert.notEqual(f.nodes[0].to,null);
  b.signalingState='closed';b.dispatchEvent(new Event('signalingstatechange'));await until(()=>f.packets.some(m=>m.count===0));
  assert.equal(f.nodes[0].to,null);assert.equal(audio.readyState,'live');assert.equal(audio.enabled,true);assert.equal(vid.enabled,true);
  const reports=f.packets.filter(m=>m.type==='sources');
  assert.deepEqual(reports.map(m=>m.count),[1,2,1,0]);assert(reports.every(m=>m.takeoverEligible===false));
});
test('solo start reports zero only after running; late peers deliver exact mono PCM and ACK replenishes bounded credit',async t=>{
  const f=fixture(t);assert.equal((await f.start()).ok,true);await f.ready(0);f.audio();await turn();assert.equal(f.packets.some(m=>m.type==='pcm'),false);
  const pc=new f.g.RTCPeerConnection();pc.receive(new f.Track());await until(()=>f.packets.some(m=>m.count===1));
  const expected=Float32Array.from({length:4096},(_,i)=>0.45*Math.sin(2*Math.PI*880*i/48000));
  for(let i=0;i<4;i++)f.audio(expected);await until(()=>f.packets.filter(m=>m.type==='pcm').length===4);
  assert.equal(expected.byteLength,4096*4);const packet=f.packets.find(m=>m.type==='pcm').samples;
  assert(packet instanceof Float32Array);assert.deepEqual(packet,expected);assert.notEqual(packet.buffer,expected.buffer);
  f.ports[0].postMessage({type:'ack'});await turn();await turn();f.audio(expected);
  await until(()=>f.packets.filter(m=>m.type==='pcm').length===5);f.audio(expected);
  await until(()=>f.packets.some(m=>m.error==='relay-overrun'));assert.equal(f.contexts[0].state,'closed');
  assert.equal(f.timers.size,0);assert.equal(f.nodes[0].to,null);assert.equal(f.contexts[0].tap.onaudioprocess,null);
});
test('no stale graph on relay loss, route change, pagehide, idle solo or outstanding audio ACK',async t=>{
  for(const reason of ['closed','route','pagehide','heartbeat','unacked','stalled']){
    const f=fixture(t);if(['unacked','stalled'].includes(reason)){const pc=new f.g.RTCPeerConnection();pc.receive(new f.Track());f.pc=pc;}
    await f.start();await f.ready(f.pc?1:0);
    if(reason==='closed')f.ports[0].postMessage({type:'closed'});
    if(reason==='route'){f.g.location.pathname='/xyz-aaaa-bbb';f.navigation.dispatchEvent(new Event('currententrychange'));}
    if(reason==='pagehide')f.events.dispatchEvent(new Event('pagehide'));
    if(reason==='heartbeat')f.seek(5000);
    if(['unacked','stalled'].includes(reason)){
      if(reason==='unacked')f.audio();f.seek(1000);await until(()=>f.packets.some(m=>m.type==='ping'));
      f.ports[0].postMessage({type:'pong'});await turn();await turn();f.seek(5001);
      await until(()=>f.packets.some(m=>m.error===(reason==='unacked'?'relay-timeout':'audio-stalled')));
    }
    await until(()=>f.contexts[0].state==='closed');assert.equal(f.timers.size,0);assert.equal(f.timeout.size,0);
    assert(f.nodes.every(n=>n.to===null));
  }
});
test('cancel during async signature verification and during suspended graph: no reactivation or orphan resources',async t=>{
  const f=fixture(t,{suspended:true}),key=randomUUID(),proof=await sign(key);const checking=f.api.start(key,room,proof);
  f.api.stop(key);assert.equal((await checking).error,'cancelled');assert.equal(f.handoffs.length,0);
  await f.start();f.ports[0].postMessage({type:'ready'});await until(()=>f.contexts.length===1);
  assert.equal(f.reads,0);assert.equal(f.packets.some(m=>m.type==='sources'),false);f.api.stop(f.key);assert.equal(f.contexts[0].state,'closed');
  f.unblock();await turn();assert.equal(f.contexts[0].state,'closed');assert.equal(f.contexts[0].tap.to,null);assert.equal(f.packets.some(m=>m.type==='sources'),false);assert.equal(f.timers.size,0);
});
test('oversized source set or malformed audio fails closed without truncating capture',async t=>{
  const many=fixture(t), pc=new many.g.RTCPeerConnection();for(let i=0;i<65;i++)pc.receive(new many.Track());
  await many.start();many.ports[0].postMessage({type:'ready'});await until(()=>many.packets.some(m=>m.error==='too-many-sources'));
  assert.equal(many.contexts[0].state,'closed');assert.equal(many.packets.some(m=>m.type==='sources'),false);assert.equal(many.nodes.length,0);
  const bad=fixture(t);const b=new bad.g.RTCPeerConnection();b.receive(new bad.Track());await bad.start();await bad.ready(1);
  bad.audio(new Float32Array(4097));await until(()=>bad.packets.some(m=>m.error==='invalid-pcm'));assert.equal(bad.packets.some(m=>m.type==='pcm'),false);
});
test('stop/restart keeps the same original receiver available without retaining old nodes or reading while stopped',async t=>{
  const f=fixture(t),pc=new f.g.RTCPeerConnection(),track=new f.Track();pc.receive(track);await f.start();await f.ready(1);
  const first=f.nodes[0];assert.equal(f.api.stop(f.key).ok,true);const reads=f.reads;
  pc.dispatchEvent(new Event('track'));assert.equal(f.reads,reads);assert.equal(first.to,null);assert.equal(track.readyState,'live');
  f.packets.length=0;await f.start();await f.ready(1);assert.equal(f.nodes.length,2);assert.equal(f.nodes[1].track,track);assert.equal(first.to,null);
});

test('same-document room switch never attaches a lingering peer from the old call',async t=>{
  const f=fixture(t), first=new f.g.RTCPeerConnection();first.receive(new f.Track());
  const next='xyz-aaaa-bbb';f.g.location.pathname=`/${next}`;
  f.key=randomUUID();const r=await f.api.start(f.key,next,await sign(f.key,next));assert.equal(r.ok,true);
  f.ports[0].postMessage({type:'ready'});await until(()=>f.packets.some(m=>m.error==='ambiguous-room'));
  assert.equal(f.reads,0);assert.equal(f.nodes.length,0);assert.equal(f.contexts[0].state,'closed');
});
test('large audio-clock discontinuity cannot silently masquerade as continuous capture',async t=>{
  const f=fixture(t), pc=new f.g.RTCPeerConnection();pc.receive(new f.Track());await f.start();await f.ready(1);
  const block=new Float32Array(4096);f.audio(block,2);f.audio(block,2+4096/48000);f.audio(block,2.7);
  await until(()=>f.packets.some(m=>m.error==='audio-gap'));assert.equal(f.contexts[0].state,'closed');
  assert.equal(f.packets.filter(m=>m.type==='pcm').length,2);
});

test('Meet mute, unmute and sender churn never attach a PRE-encoder microphone or screen-share track',async t=>{
  const f=fixture(t), pc=new f.g.RTCPeerConnection();pc.connectionState='connected';
  const mic=new f.Track(),next=new f.Track(),screen=new f.Track(),remote=new f.Track();
  mic.muted=next.muted=screen.muted=false;
  mic.getSettings=next.getSettings=()=>({deviceId:'physical-mic',groupId:'local-audio'});
  screen.getSettings=()=>({displaySurface:'monitor'});
  const sender={track:mic,getParameters:()=>({encodings:[{active:true}]})};
  let direction='sendrecv',senderReads=0;
  pc.localLines=[{currentDirection:'sendrecv',receiver:{track:null},get sender(){senderReads++;return sender;}}];
  f.g.document.querySelectorAll=()=>[{isConnected:true,checkVisibility:()=>true,getClientRects:()=>[{}],getAttribute:()=>direction==='sendrecv'?'Turn off microphone':'Turn on microphone'}];
  await f.start();await f.ready(0);assert.equal(f.nodes.length,0);
  pc.receive(remote);await until(()=>f.packets.some(m=>m.type==='sources'&&m.count===1));
  const samples=new Float32Array(4096).fill(.25);
  for(const [i,track] of [mic,mic,next,screen,null].entries()){
    // Include a service muting without disabling the physical track, a rapid
    // off/on inside one PCM callback, a replacement mic, and a shared tab.
    sender.track=track;direction=i===1?'inactive':'sendrecv';pc.localLines[0].currentDirection=direction;
    if(i===2){mic.enabled=false;mic.enabled=true;}
    pc.dispatchEvent(new Event('signalingstatechange'));f.audio(samples);
    await until(()=>f.packets.filter(m=>m.type==='pcm').length===i+1);
    f.ports[0].postMessage({type:'ack'});await turn();await turn();
  }
  assert.deepEqual(f.nodes.map(n=>n.track),[remote]);assert.equal(senderReads,0);
  assert.equal(f.packets.some(m=>m.type==='self-pcm'||m.type==='self-state'&&m.on===true),false);
  assert(f.packets.filter(m=>m.type==='pcm').every(m=>m.samples[0]===.25));
  assert.equal(f.forbidden,0); // No device request, network call, or stop on a borrowed track.
});

test('unnegotiated, inactive and send-only lines never become remote input even when the source is audio',async t=>{
  const f=fixture(t),pc=new f.g.RTCPeerConnection();
  for(const dir of ['sendonly','inactive',null])pc.receive(new f.Track(),dir);
  await f.start();await f.ready(0);f.audio();await turn();
  assert.equal(f.nodes.length,0);assert(!f.packets.some(m=>m.type==='pcm'||m.type==='self-pcm'));
});

test('prefers direct per-track MediaStreamTrackProcessor (bypassing WebAudio silent-track bug), mixes multiple receivers, and closes resources',async t=>{
  let audioContextCalls=0, closedFrames=0, cancelled=0;
  const queues=new Map(), waiters=new Map();
  const push=(track,frame)=>{const w=waiters.get(track);if(w){waiters.delete(track);w({value:frame,done:false});}else queues.get(track).push(frame);};
  class Context { constructor(){audioContextCalls++;throw Error('Direct TrackProcessor mode should not create AudioContext');} }
  class Processor {
    constructor({track}){
      this.track=track; queues.set(track,[]);
      this.readable={getReader:()=>({
        read:()=>{const q=queues.get(track);return q.length?Promise.resolve({value:q.shift(),done:false}):new Promise(r=>{waiters.set(track,r);});},
        cancel:async()=>{cancelled++;const w=waiters.get(track);if(w){waiters.delete(track);w({done:true});}}
      })};
    }
  }
  const f=fixture(t);
  const g2={...f.g,RTCPeerConnection:f.PC,webkitRTCPeerConnection:f.PC,AudioContext:Context,MediaStreamTrackProcessor:Processor};
  Object.defineProperty(g2,'__crispMeetAuthorityV1',{value:jwk,writable:false,configurable:false});
  g2.window=g2; g2.top=g2;
  const handoffs=[], packets=[], ports=[];
  g2.postMessage=(data,target,ps)=>{handoffs.push(data);ports.push(ps[0]);ps[0].onmessage=e=>packets.push(e.data);};
  const ctx=vm.createContext(g2);vm.runInContext(code,ctx);
  const api=g2.__crispMeetInboundV1, pc=new g2.RTCPeerConnection();
  const trackA=new f.Track(), trackB=new f.Track();
  pc.receive(trackA); pc.receive(trackB);
  const key=randomUUID(), proof=await sign(key);
  assert.equal((await api.start(key,room,proof)).ok,true);
  ports[0].postMessage({type:'ready'});
  await until(()=>packets.some(m=>m.type==='sources'&&m.count===2));
  // Feed 9 x 480-sample frames (= 4320 samples) on both tracks -> must sum (0.25 + 0.15 = 0.40) into 1 exact 4096-sample PCM packet!
  for(let n=0;n<9;n++){
    for(const [tr,val] of [[trackA,0.25],[trackB,0.15]]){
      const data=new Float32Array(480).fill(val);
      push(tr,{sampleRate:48000,numberOfFrames:480,numberOfChannels:1,timestamp:n*10000,
        copyTo(dst,opts){assert.equal(opts.format,'f32-planar');dst.set(data);},
        close(){closedFrames++;}});
    }
  }
  await until(()=>packets.some(m=>m.type==='pcm'));
  const pcm=packets.find(m=>m.type==='pcm');
  assert.equal(pcm.samples.length,4096);
  assert.ok(Math.abs(pcm.samples[0]-0.40)<1e-5);
  assert.ok(Math.abs(pcm.samples[4095]-0.40)<1e-5);
  assert.equal(audioContextCalls,0);
  assert.equal(closedFrames,18);
  assert.equal(api.stop(key).ok,true);
  assert.equal(cancelled,2);
  ports[0].close();
});

test('direct MediaStreamTrackProcessor flushes short remote tail (<4096 samples) after DTX pause instead of dropping behind silence',async t=>{
  const queues=new Map(), waiters=new Map();
  const push=(track,frame)=>{const w=waiters.get(track);if(w){waiters.delete(track);w({value:frame,done:false});}else queues.get(track).push(frame);};
  class Processor {
    constructor({track}){
      this.track=track; queues.set(track,[]);
      this.readable={getReader:()=>({
        read:()=>{const q=queues.get(track);return q.length?Promise.resolve({value:q.shift(),done:false}):new Promise(r=>{waiters.set(track,r);});},
        cancel:async()=>{const w=waiters.get(track);if(w){waiters.delete(track);w({done:true});}}
      })};
    }
  }
  const f=fixture(t);
  const g2={...f.g,RTCPeerConnection:f.PC,webkitRTCPeerConnection:f.PC,MediaStreamTrackProcessor:Processor};
  Object.defineProperty(g2,'__crispMeetAuthorityV1',{value:jwk,writable:false,configurable:false});
  g2.window=g2; g2.top=g2;
  const packets=[], ports=[];
  g2.postMessage=(_data,_target,ps)=>{ports.push(ps[0]);ps[0].onmessage=e=>packets.push(e.data);};
  vm.runInContext(code,vm.createContext(g2));
  const api=g2.__crispMeetInboundV1, pc=new g2.RTCPeerConnection(), track=new f.Track();
  pc.receive(track);
  const key=randomUUID(), proof=await sign(key);
  assert.equal((await api.start(key,room,proof)).ok,true);
  ports[0].postMessage({type:'ready'});
  await until(()=>packets.some(m=>m.type==='sources'&&m.count===1));
  // Remote says a short 10 ms word (480 samples < 4096 batch), then WebRTC DTX pauses frames.
  const word=new Float32Array(480).fill(0.35);
  push(track,{sampleRate:48000,numberOfFrames:480,numberOfChannels:1,timestamp:0,
    copyTo(dst){dst.set(word);}, close(){}});
  await turn(); await turn();
  assert.equal(packets.some(m=>m.type==='pcm'),false);
  // Advance clock 160 ms and trigger mixTimer -> stale tail must be flushed, not discarded!
  f.seek(160);
  await until(()=>packets.some(m=>m.type==='pcm'));
  const pcm=packets.find(m=>m.type==='pcm');
  assert.equal(pcm.samples.length,4096);
  assert.ok(Math.abs(pcm.samples[0]-0.35)<1e-5);
  assert.ok(Math.abs(pcm.samples[479]-0.35)<1e-5);
  assert.equal(pcm.samples[480],0);
  assert.equal(api.stop(key).ok,true);
  ports[0].close();
});
