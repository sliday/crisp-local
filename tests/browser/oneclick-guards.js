// A page with a disabled hardware Permissions Policy AND throwing capture APIs. Fail closed.
(() => {
  const g=globalThis.fixtureGuards={attempts:[],contexts:[],ready:false};
  const check=(v,m)=>{if(!v) throw Error(m)};
  try {
    const policy=document.permissionsPolicy||document.featurePolicy;
    check(policy && ['microphone','camera','display-capture'].every(f=>!policy.allowsFeature(f)),'Hardware access not disabled');
    const trap=name=>()=>{g.attempts.push(name);throw Error('Forbidden platform API: '+name)};
    for(const k of ['getUserMedia','getDisplayMedia','enumerateDevices']) Object.defineProperty(navigator.mediaDevices,k,{value:trap(k)});
    for(const k of ['getUserMedia','webkitGetUserMedia']) if(k in navigator) Object.defineProperty(navigator,k,{value:trap(k)});
    check('sinkId' in AudioContext.prototype,'Requires a hardware-free AudioContext sink');
    const Native=AudioContext;
    class Silent extends Native {constructor(opts){super({...opts,sinkId:{type:'none'}});g.contexts.push(this);check(this.sinkId?.type==='none','Hardware-free sink unavailable');}}
    window.AudioContext=Silent;if('webkitAudioContext' in window)window.webkitAudioContext=Silent;
    // Constructor identity captured for the fixture's transmitters only. All receive peers use the actual MAIN wrapper.
    g.senderPC=window.RTCPeerConnection;
    g.ready=true;
  } catch(e){g.error=e.message;}
})();
