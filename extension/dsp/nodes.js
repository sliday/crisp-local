// Preload before capturing the Meet tab. Never silently substitute raw audio.
export async function noiseNodes(ctx,onFault,backend="werman"){
  if(ctx.sampleRate!==48000)throw Error('Noise suppression needs a 48 kHz audio context.');
  if(!['werman','werman-gentle','classic'].includes(backend))throw Error('Unknown noise filter');
  const url=chrome.runtime.getURL(backend==='classic'?'dsp/rnnoise.wasm':'dsp/werman.wasm');
  const [resp]=await Promise.all([fetch(url,{credentials:'omit',redirect:'error'}),ctx.audioWorklet.addModule(chrome.runtime.getURL('dsp/worklet.js'))]);
  if(!resp.ok)throw Error('Bundled denoiser unavailable. Reload the extension.');
  const module=await WebAssembly.compile(await resp.arrayBuffer());
  const nodes=await Promise.all(['me','remote'].map(()=>new Promise((resolve,reject)=>{
    const n=new AudioWorkletNode(ctx,'crisp-local-rnnoise',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1,channelCountMode:'explicit',channelInterpretation:'speakers',processorOptions:{module,backend}});
    const timer=setTimeout(()=>reject(Error('Noise processor startup timeout')),5000);
    n.onprocessorerror=()=>{clearTimeout(timer);reject(Error('Noise processor failed'));onFault();};
    n.port.onmessage=e=>{clearTimeout(timer);if(e.data==='ready')resolve(n);else reject(Error(e.data?.error||'Noise processor failed'));};
  })));
  return {me:nodes[0],remote:nodes[1]};
}
