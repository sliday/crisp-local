// Only the actor, capture provider and receiver address are simulated. No live Chrome API calls.
const run = document.querySelector('#run'), log = document.querySelector('#log');
const print = text => { log.textContent += text+'\n'; };
const check = (v, why) => { if (!v) throw Error(why); };
const sleep = ms => new Promise(ok=>setTimeout(ok,ms));
const inputId = 'synthetic-stream', micId = 'synthetic-mic';
const pairing = 'synthetic-fixture-only'; // Public sentinel, NOT the receiver key.
const requests = [], signals = [], observedStates = [], sources = [], contexts = [];
let forbidden = 0, allowMic = false, listener;

// A real silent audio sink, not the physical default speaker. Never silently fall back.
class SilentContext extends AudioContext {
  constructor(opts) {
    super({...opts,sinkId:{type:'none'}});
    contexts.push(this);
    check(this.sinkId?.type==='none','Browser lacks the requested silent audio sink');
  }
}
let synth;
function oscillators(hz) {
  // Sine harmonics weighted around vowel formants, with vibrato and syllable modulation.
  const ctx=synth, out=ctx.createMediaStreamDestination(), voice=ctx.createOscillator(), amp=ctx.createGain();
  const cos=new Float32Array(45), sin=new Float32Array(45);
  for(let k=1;k<sin.length;k++) {
    const f=k*hz, bell=(c,w)=>Math.exp(-(((f-c)/w)**2));
    sin[k]=(.30*bell(730,130)+.27*bell(1250,160)+.12*bell(2580,170)+.16/k)/Math.sqrt(k);
  }
  voice.setPeriodicWave(ctx.createPeriodicWave(cos,sin,{disableNormalization:true}));
  voice.frequency.value=hz; amp.gain.value=.5;
  const mod=(freq,depth,param)=>{const o=ctx.createOscillator(),g=ctx.createGain(); o.frequency.value=freq;g.gain.value=depth;o.connect(g).connect(param);o.start();return o;};
  const lfos=[mod(.75,.04*hz,voice.frequency),mod(3.3,.018*hz,voice.frequency),mod(2.7,.32,amp.gain)];
  voice.connect(amp).connect(out); voice.start(); sources.push({voice,lfos,out}); return out.stream;
}
const media={async getUserMedia(q) {
  check(q.video===false && q.audio,'Unexpected capture constraints');
  if(q.audio.mandatory?.chromeMediaSource==='tab' && q.audio.mandatory.chromeMediaSourceId===inputId) {
    requests.push('tab'); return oscillators(118);
  }
  if(allowMic && q.audio.deviceId?.exact===micId) { requests.push('mic'); return oscillators(196); }
  throw Error('Refused a non-fixture stream request');
}};
const runtime={
  id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', getURL:p=>new URL('/extension/'+p,location.origin).href,
  onMessage:{addListener:fn=>{check(!listener,'Duplicate listener');listener=fn;}},
  async sendMessage(m){ signals.push(m.type);
    if(m.type==='crisp:engine-refresh') return {token:pairing};
    if(m.type==='crisp:engine-verify') return {offscreen:true};
    if(m.type==='crisp:engine-changed') { observedStates.push(command('status')); return {}; }
    throw Error('Unknown simulated runtime message');
  },
};
function command(op, fields={}) {
  const message={type:'crisp:engine',op,tabId:41,room:'syn-thet-ica',...fields};
  return new Promise((ok,no)=>{
    const timer=setTimeout(()=>no(Error('Engine timed out on '+op)),45000);
    const reply=v=>{clearTimeout(timer);ok(v);};
    if(listener(message,{id:runtime.id,url:runtime.getURL('worker.js')},reply)!==true) {clearTimeout(timer);no(Error('Worker command rejected: '+op));}
  });
}
function relay(input, opts) {
  const u=new URL(input);
  check(u.origin==='http://127.0.0.1:47832' && /^\/sessions(?:\/|$)/.test(u.pathname) && !u.search && !u.hash,'Unexpected engine request');
  return fetch('/receiver'+u.pathname,opts); // Never fetch the engine's original URL.
}
async function post(p,v) {
  const r=await fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(v)}), result=await r.json();
  check(r.ok,result.error||'Fixture request failed');return result;
}
function guards() {
  const policy=document.permissionsPolicy||document.featurePolicy;
  check(policy && ['microphone','camera','display-capture'].every(f=>!policy.allowsFeature(f)),'Hardware capture not disabled by document policy');
  const trap=()=>{forbidden++;throw Error('Forbidden platform capture API');};
  for(const name of ['getUserMedia','getDisplayMedia','enumerateDevices']) {
    Object.defineProperty(navigator.mediaDevices,name,{value:trap}); check(navigator.mediaDevices[name]===trap,'Capture tripwire not installed');
  }
  check('sinkId' in AudioContext.prototype,'Requires a Chrome-family browser supporting silent AudioContext sinks');
  globalThis.chrome ??= {};
  Object.defineProperty(chrome,'runtime',{value:runtime,configurable:true});
}
async function recording(journal,mic) {
  allowMic=mic;
  const seen=requests.length, before=sources.length;
  print('Starting '+(mic?'explicit synthetic mic':'default mic off')+'…');
  const start=await command('start',{streamId:inputId,token:'simulate-initial-refresh',...(mic?{includeMic:true,deviceId:micId}:{})});
  check(start.phase==='recording' && start.mic===mic,'Start failed: '+JSON.stringify(start));
  check(requests.slice(seen).join(',')===(mic?'tab,mic':'tab'),'Wrong capture acquisition sequence');
  const [row,...others]=await journal.sessions(); check(row?.state==='writing'&&!others.length,'Missing real, isolated writing journal row');
  await sleep(mic?2600:3200);
  if(mic) {
    const off=await command('mic-off'); allowMic=false; check(off.phase==='recording' && !off.mic,'Mic did not turn off');
    check(sources[before+1].out.stream.getAudioTracks()[0].readyState==='ended','Synthetic mic was not released');
    await sleep(2200);
  }
  const notices=observedStates.length, stop=await command('stop');
  check(stop.phase==='idle' && stop.outcome==='saved' && !stop.mic,'Stop was not saved: '+JSON.stringify(stop));
  const states=await Promise.all(observedStates.slice(notices));
  check(states.some(s=>s.phase==='idle'&&s.outcome==='saved'&&!s.mic),'No worker notification of the final saved state');
  const status=await command('status'); check(status.phase==='idle'&&status.outcome==='saved'&&!status.mic,'Stopped status not observable');
  check(sources.slice(before).every(s=>s.out.stream.getTracks().every(t=>t.readyState==='ended')),'Engine did not stop input tracks');
  check(!(await journal.sessions()).length && !await journal.firstChunk(row.id),'Delivered session/chunks left in IDB');
  check(forbidden===0,'Native capture was attempted');
  const proof=await post('/verify',{id:row.id,mic}); print(JSON.stringify(proof,null,2));
}
run.onclick=async()=>{
  run.disabled=true;log.textContent='';
  try {
    guards(); synth=new SilentContext({sampleRate:48000}); await synth.resume();
    const {createEngine,registerEngine}=await import('/extension/background-recorder.js');
    const journal=await import('/extension/store.js');
    registerEngine(runtime,createEngine({runtime,media,Context:SilentContext,request:relay}));
    await recording(journal,false);await recording(journal,true);
    check(signals.filter(x=>x==='crisp:engine-refresh').length===2,'Expected two mock native refreshes');
    check(forbidden===0,'A capture tripwire fired');await post('/done',{});
    print('PASS: real engine, silent Web Audio/WASM, MediaRecorder, IDB, isolated HTTP and decoded WebMs. No hardware capture requests.');
  } catch(e) {print('FAIL: '+e.message);}
  finally {
    for(const {voice,lfos,out} of sources){voice.stop();lfos.forEach(o=>o.stop());out.stream.getTracks().forEach(t=>t.stop());}
    for(const c of contexts) if(c.state!=='closed') await c.close().catch(()=>{});
  }
};
