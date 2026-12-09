import {WermanFilter} from './werman-engine.js';
import {NoiseFilter} from './engine.js';
class CrispNoise extends AudioWorkletProcessor {
  constructor(opts){super();try{if(sampleRate!==48000)throw Error('48 kHz required');const {module,backend='classic'}=opts.processorOptions;this.filter=backend==='classic'?new NoiseFilter(module):new WermanFilter(module,{threshold:backend==='werman-gentle'?.50:.85});this.port.onmessage=e=>{if(e.data==='close'){this.filter?.close();this.filter=null;}};this.port.postMessage('ready');}catch(e){this.port.postMessage({error:e.message});}}
  process(inputs,outputs){if(!this.filter)return false;const output=outputs[0]?.[0];if(output)this.filter.render(inputs[0]?.[0],output);return true;}
}
registerProcessor('crisp-local-rnnoise',CrispNoise);
