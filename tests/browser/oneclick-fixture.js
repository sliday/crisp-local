const ui=document.querySelector('#log'), integrated=document.querySelector('#run'), baseline=document.querySelector('#baseline');
const print=t=>{ui.textContent+=t+'\n'}, check=(v,m)=>{if(!v)throw Error(m)}, sleep=ms=>new Promise(r=>setTimeout(r,ms));
const g=globalThis.fixtureGuards, room='syn-thet-ica', tabId=41, nonce=crypto.randomUUID();
const pairs=[], sources=[], contexts=g.contexts;
let synth, localVoice, marker;
const markerHz=3487;
function vowel(hz) {
  // Same deterministic vocal-like generator as engine-fixture.js; known to pass Werman, unlike a plain sine.
  const ctx=synth,out=ctx.createMediaStreamDestination(),voice=ctx.createOscillator(),amp=ctx.createGain();
  const cos=new Float32Array(45),sin=new Float32Array(45);
  for(let k=1;k<sin.length;k++) {const f=k*hz,bell=(c,w)=>Math.exp(-(((f-c)/w)**2));sin[k]=(.30*bell(730,130)+.27*bell(1250,160)+.12*bell(2580,170)+.16/k)/Math.sqrt(k);}
  voice.setPeriodicWave(ctx.createPeriodicWave(cos,sin,{disableNormalization:true}));voice.frequency.value=hz;amp.gain.value=.5;
  const mod=(freq,depth,param)=>{const o=ctx.createOscillator(),gain=ctx.createGain();o.frequency.value=freq;gain.gain.value=depth;o.connect(gain).connect(param);o.start();return o;};
  const lfos=[mod(.75,.04*hz,voice.frequency),mod(3.3,.018*hz,voice.frequency),mod(2.7,.32,amp.gain)];
  voice.connect(amp).connect(out); voice.start(); sources.push({voice,lfos,out}); return out.stream;
}
// The page's real native sender stays enabled throughout. Its vowel and stable marker represent
// a private aside before any downstream application mute, NOT an assertion that Meet sends it.
function privateInput() {
  const stream=vowel(211),out=sources.at(-1).out,gain=synth.createGain();
  marker=synth.createOscillator();marker.frequency.value=markerHz;gain.gain.value=.18;
  marker.connect(gain).connect(out);marker.start();return stream;
}
function showMic(state){
  let button=document.querySelector('#fixture-mic');if(!button){button=document.createElement('button');button.id='fixture-mic';document.body.append(button);}
  const label=state==='muted'?'Turn on microphone (Ctrl + D)':'Turn off microphone (Ctrl + D)';
  button.setAttribute('aria-label',label);button.setAttribute('data-tooltip',label);button.setAttribute('data-is-muted',String(state==='muted'));
  button.textContent=label;button.hidden=state==='unknown';
}
function until(test,label,ms=12000) {const end=performance.now()+ms;return (async()=>{while(!await test()){if(performance.now()>end)throw Error('Timed out: '+label);await sleep(50);}})();}
async function join(hz) {
  const s=new g.senderPC({iceServers:[]}), r=new RTCPeerConnection({iceServers:[]}); // only r is in the observed application
  // In Chromium, a remote RTP track may not initialize WebRTC playout to Web Audio until
  // a page-owned media element consumes it (as in Meet). Attach ONLY an always-muted element.
  // The recorder never sees this element; it still discovers and reads native receivers by itself.
  const player=document.createElement('audio');player.muted=true;player.defaultMuted=true;player.volume=0;
  r.addEventListener('track',e=>{player.srcObject=new MediaStream([e.track]);void player.play().catch(()=>{});});
  // Counterparty was constructed using the original PC, outside the observer. Use its decoded
  // RTP as a positive control; never register that receiver with the application observer.
  const monitor=document.createElement('audio');monitor.muted=true;monitor.defaultMuted=true;monitor.volume=0;
  let analyser,monitorNode;const silentBus=synth.createGain();silentBus.gain.value=0;silentBus.connect(synth.destination);
  s.addEventListener('track',e=>{const stream=new MediaStream([e.track]);monitor.srcObject=stream;void monitor.play().catch(()=>{});
    analyser=synth.createAnalyser();analyser.fftSize=4096;analyser.smoothingTimeConstant=0;
    monitorNode=synth.createMediaStreamSource(stream);monitorNode.connect(analyser).connect(silentBus);
  });
  const pair={s,r,markerDb(){if(!analyser)return -Infinity;const bins=new Float32Array(analyser.frequencyBinCount);analyser.getFloatFrequencyData(bins);
      return bins[Math.round(markerHz*analyser.fftSize/synth.sampleRate)];},
    close(){for(const el of [player,monitor]){el.pause();el.srcObject=null;}monitorNode?.disconnect();analyser?.disconnect();silentBus.disconnect();s.close();r.close();}};pairs.push(pair);
  check(!s.getConfiguration().iceServers.length&&!r.getConfiguration().iceServers.length,'Expected host-only ICE');
  const stream=vowel(hz);s.addTransceiver(stream.getAudioTracks()[0],{direction:'sendrecv',streams:[stream]});
  // Complete host ICE gathering before transferring descriptions. No signaling service, no TURN/STUN URLs.
  // Chromium may enumerate mDNS host candidates, but both description objects stay within this tab.
  const offer=await s.createOffer();await s.setLocalDescription(offer); await until(()=>s.iceGatheringState==='complete','offer ICE');
  await r.setRemoteDescription(s.localDescription);r.addTrack(localVoice.getAudioTracks()[0],localVoice);await r.setLocalDescription(await r.createAnswer());await until(()=>r.iceGatheringState==='complete','answer ICE');
  await s.setRemoteDescription(r.localDescription);await until(()=>r.connectionState==='connected','local receiver connected');
  check(r.getReceivers().some(x=>x.track?.kind==='audio'),'Receiver has no audio track');
  check(r.getTransceivers().some(t=>t.currentDirection==='sendrecv'&&t.sender.track===localVoice.getAudioTracks()[0]),'Expected negotiated bidirectional sender');
  await until(()=>pair.markerDb()>-40,'private marker in counterparty RTP');return pair;
}
function eventBus(){const fns=new Set();return {addListener(f){fns.add(f)},removeListener(f){fns.delete(f)},emit(...a){return [...fns].map(f=>f(...a));}};}
let portRef,closed=false;
const metrics={frames:0,nonzero:0,highest:0,sources:[],portRequests:0,bytes:0,selfFrames:0,selfOn:0};
const runtime={id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',getURL:p=>new URL('/extension/'+p,location.origin).href,onConnect:eventBus(),onMessage:eventBus(),
  async sendMessage(m){if(m.type==='crisp:engine-refresh')return {token:'synthetic-fixture-only'};if(m.type==='crisp:engine-verify')return {offscreen:true};if(m.type==='crisp:engine-changed')return {};throw Error('Unexpected runtime sendMessage: '+m.type);},
  connect({name}){
    check(name==='crisp-inbound-v1:'+nonce,'Unexpected port name');metrics.portRequests++;
    const sender={id:this.id,tab:{id:tabId},frameId:0,documentId:crypto.randomUUID(),url:'https://meet.google.com/'+room,origin:'https://meet.google.com'};
    const mainSide={name,onMessage:eventBus(),onDisconnect:eventBus()},engineSide={name,sender,onMessage:eventBus(),onDisconnect:eventBus()};
    let alive=true;
    for(const [p,other] of [[mainSide,engineSide],[engineSide,mainSide]]) {
      p.postMessage=m=>{check(alive,'Runtime port disconnected'); const packet=JSON.parse(JSON.stringify(m));
        if(other===engineSide){if(packet.type==='self-pcm')metrics.selfFrames++;if(packet.type==='self-state'&&packet.on)metrics.selfOn++;if(packet.type==='state')metrics.sources.push(packet.sources);
          if(packet.type==='pcm') {const a=Uint8Array.from(atob(packet.data),c=>c.charCodeAt(0)), f=new Float32Array(a.buffer);check(f.length===4096,'bad PCM size');let sum=0;for(const x of f){check(Number.isFinite(x),'bad PCM value');sum+=x*x;}const level=Math.sqrt(sum/f.length);metrics.highest=Math.max(metrics.highest,level);if(level>.001)metrics.nonzero++;metrics.frames++;metrics.bytes+=a.length;}}
        queueMicrotask(()=>{if(alive)other.onMessage.emit(packet,other)});};
      p.disconnect=()=>{if(!alive)return;alive=false;closed=true;queueMicrotask(()=>{mainSide.onDisconnect.emit(mainSide);engineSide.onDisconnect.emit(engineSide);});};
    }
    portRef=engineSide;queueMicrotask(()=>runtime.onConnect.emit(engineSide));return mainSide;
  },
};
const worker={id:runtime.id,url:runtime.getURL('worker.js')};
function message(m){return new Promise((ok,no)=>{const timer=setTimeout(()=>no(Error('No reply: '+(m.op||m.type))),25000);const reply=x=>{clearTimeout(timer);ok(x)};runtime.onMessage.emit(m,worker,reply);});}
const command=(op,fields={})=>message({type:'crisp:engine',op,tabId,room,...fields});
function request(input,opts){const u=new URL(input);check(u.origin==='http://127.0.0.1:47832'&&/^\/sessions(?:\/|$)/.test(u.pathname)&&!u.search&&!u.hash,'Unexpected engine request');return fetch('/receiver'+u.pathname,opts);}
async function post(p,v){const r=await fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(v)}),v2=await r.json();check(r.ok,v2.error||p);return v2;}
function installPlatform(){
  const never=name=>()=>{g.attempts.push(name);throw Error('Forbidden fallback: '+name)};
  globalThis.chrome??={};
  Object.defineProperties(chrome,{runtime:{value:runtime,configurable:true},tabCapture:{value:undefined,configurable:true},desktopCapture:{value:{chooseDesktopMedia:never('desktopCapture')},configurable:true}});
  check(chrome.tabCapture===undefined,'tabCapture must be unavailable');
}
async function run(full){
  ui.textContent='';integrated.disabled=baseline.disabled=true;
  let isRecording=false, armed=false, main, journal, retained;
  try{
    // resume on the actual user gesture (never resume a hardware output sink).
    synth=new AudioContext({sampleRate:48000}); await synth.resume();
    localVoice=privateInput();showMic('muted');
    const leave=document.createElement('button');leave.setAttribute('aria-label','Leave call');leave.textContent='Leave call';document.body.append(leave);
    installPlatform(); await import('/relay.js');
    main=globalThis.__crispMeetInboundV1;check(main?.start,'MAIN early observer missing');
    const deny=await main.start(nonce,room,{});check(deny?.ok===false && deny.error==='invalid-proof','Unsigned attempt was not rejected by early observer: '+JSON.stringify(deny));
    check(metrics.portRequests===0 && contexts.length===1,'Unsigned attempt activated capture');
    if(full){
      const [{createEngine,registerEngine},{inboundPorts}]=await Promise.all([import('/extension/background-recorder.js'),import('/extension/inbound-source.js')]);
      journal=await import('/extension/store.js');const ports=inboundPorts(runtime);runtime.onConnect.addListener(ports.connect);
      registerEngine(runtime,createEngine({runtime,ports,Context:AudioContext,request}));
      const authorization={streamId:nonce,token:'synthetic-fixture-only',capturePolicy:'meeting-receivers-v1',mode:'meet-inbound',includeMic:false};
      const denied=[...['desktop','tab','tabCapture',undefined].map(mode=>({mode})),{includeMic:true},{capturePolicy:undefined}];
      for(const delta of denied){
        const rejected=await command('start',{...authorization,...delta});
        check(rejected.phase==='idle'&&rejected.outcome==='error'&&g.attempts.length===0,'Unsafe start not rejected: '+Object.keys(delta)+' '+JSON.stringify(rejected));
      }
    }else{
      // Isolated diagnostic only. This branch validates real observer+relay, not recorder/DSP/delivery.
      runtime.onConnect.addListener(p=>{p.onMessage.addListener(m=>{p.postMessage({type:m.type==='state'?'pong':'ack'})}); p.postMessage({type:'armed'});});
    }
    const proof=await post('/consent',{key:nonce,room});
    const arm=await message({type:'crisp:inbound-arm',room,key:nonce});check(arm?.ok,'Real relay not armed');armed=true;
    const start=await main.start(nonce,room,proof);check(start?.ok,'MAIN refused early hook/consent: '+JSON.stringify(start));
    let t0, row, windows={}, markerDb={};const elapsed=()=>synth.currentTime-t0;
    if(full){const s=await command('start',{capturePolicy:'meeting-receivers-v1',mode:'meet-inbound',streamId:nonce,token:'synthetic-fixture-only',includeMic:false,noiseBackend:'werman'});
      check(s.capturePolicy==='meeting-receivers-v1'&&s.phase==='recording'&&s.mic===false&&s.mode==='meet-inbound'&&s.remoteSources===0,'Solo start failed: '+JSON.stringify(s));isRecording=true;t0=synth.currentTime;
      [row]=await journal.sessions();check(row?.state==='writing','No actual writing journal');
    }else t0=synth.currentTime;
    await until(()=>metrics.sources.includes(0),'healthy solo state');await sleep(1300);windows.solo=[.20,.95];
    check(metrics.frames===0,'Obtained PCM without a remote source'); print('Solo: healthy observer/relay, zero sources, zero capture requests.');
    for(const [label,hz] of [['first',118],['second',160]]){
      const before=metrics.nonzero,pair=await join(hz);
      await until(()=>metrics.nonzero>=before+5, label+' remote nonzero PCM');
      if(full){const s=await command('status');check(s.phase==='recording'&&s.remoteSources===1,label+' receiver count mismatch: '+JSON.stringify(s));}
      for(const [segment,state] of (label==='first'?[['unmuted','unmuted'],['muted','muted'],['resumed','unmuted']]:[['replacement','unknown']])){
        showMic(state);await sleep(400);const a=elapsed(),levels=[];
        for(let i=0;i<8;i++){await sleep(150);check(localVoice.getAudioTracks()[0]?.enabled,'Generated sender unexpectedly disabled');levels.push(pair.markerDb());}
        windows[segment]=[a,elapsed()];markerDb[segment]=Math.min(...levels);
        check(markerDb[segment]>-40,'Private-aside marker not present throughout '+segment+': '+markerDb[segment]);
        if(full){const s=await command('status');check(s.phase==='recording'&&s.remoteSources===1&&s.mic===false,'Unexpected recording state '+segment+': '+JSON.stringify(s));}
      }
      check(!closed&&metrics.nonzero>=before+12,'PCM delivery stalled: '+label);print(label+': local RTC receiver carried generated audio; nonzero PCM frames '+(metrics.nonzero-before)+'.');
      if(label==='first'){
        pair.close();await until(()=>metrics.sources.at(-1)===0,label+' receiver removed');
        if(full){const s=await command('status');check(s.phase==='recording'&&s.remoteSources===0,'Closing peer ended recording instead of returning to solo');}
      } else retained=pair; // deliberately stop with an active peer, not after its stream naturally ends
    }
    await sleep(700);
    if(full){const s=await command('stop');isRecording=false;check(s.phase==='idle'&&s.outcome==='saved','Stop not saved: '+JSON.stringify(s));
      check(!(await journal.sessions()).length&&!await journal.firstChunk(row.id),'Delivered session left in IDB');
      print('Saved recording, verifying decoded WebMs in the actual receiver store…');print(JSON.stringify(await post('/verify',{id:row.id,windows,markerDb}),null,2));
    }else{portRef?.disconnect();}
    await until(()=>closed,'runtime port closed');const end=metrics.frames;await sleep(350);check(metrics.frames===end,'PCM after stop');
    await until(()=>contexts.filter(c=>c!==synth).every(c=>c.state==='closed'),'owned audio contexts released');
    check(retained.r.connectionState==='connected'&&retained.r.getReceivers()[0]?.track?.readyState==='live','Recording stop disrupted the page-owned receiver');
    check(metrics.selfFrames===0&&metrics.selfOn===0,'Unauthorized self transport was active');
    check(g.attempts.length===0,'A forbidden capture API was called: '+g.attempts.join());check(metrics.portRequests===1,'Unexpected connection count');
    check(contexts.every(c=>c.sinkId?.type==='none'),'Hardware output sink used');
    if(full)await post('/done',{});
    print((full?'PASS: saved & decoded both tracks.':'PASS (observer/relay only, no encoder).')+' '+metrics.frames+' PCM frames, peak frame RMS '+metrics.highest.toFixed(5)+', no tabCapture or capture fallback.');
   }catch(e){print('FAIL: '+(e?.stack||e));
    const rtc=[];for(const {s,r} of pairs){try{const stats=await r.getStats(), out=await s.getStats();out.forEach(v=>{if(v.kind==='audio'&&v.type==='media-source')rtc.push({direction:'out',audioLevel:v.audioLevel,totalAudioEnergy:v.totalAudioEnergy,totalSamplesDuration:v.totalSamplesDuration});});rtc.push({connection:r.connectionState,ice:r.iceConnectionState,outIce:s.iceConnectionState,senderCandidates:s.localDescription?.sdp.match(/a=candidate:/g)?.length||0,receiverCandidates:r.localDescription?.sdp.match(/a=candidate:/g)?.length||0});stats.forEach(v=>{if(v.type==='inbound-rtp' && v.kind==='audio')rtc.push({direction:'in',packets:v.packetsReceived,bytes:v.bytesReceived,level:v.audioLevel,totalAudioEnergy:v.totalAudioEnergy,totalSamplesReceived:v.totalSamplesReceived,jitterEmitted:v.jitterBufferEmittedCount});});}catch{}}
    print('Diagnostics: '+JSON.stringify({metrics,closed,forbidden:g.attempts,contexts:contexts.map(c=>c.state),rtc}));
  }
  finally{
    if(isRecording)await command('stop').catch(()=>{});
    if(armed)await message({type:'crisp:inbound-disarm',room,key:nonce}).catch(()=>{});
    marker?.stop();for(const pair of pairs)pair.close();for(const {voice,lfos,out} of sources){voice.stop();lfos.forEach(o=>o.stop());out.stream.getTracks().forEach(t=>t.stop());}
    for(const c of contexts)if(c.state!=='closed')await c.close().catch(()=>{});
    print('Reload this page to run another test.');
  }
}
ui.textContent='Ready. Real observer and isolated local RTC test; microphone/camera/display capture disabled.';
integrated.disabled=baseline.disabled=false;integrated.onclick=()=>run(true);baseline.onclick=()=>run(false);
