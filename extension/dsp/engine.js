// A private 10-ms RNNoise frame buffer per audio route. No fetch, no device access.
export class NoiseFilter {
  constructor(module) {
    let x;
    x=new WebAssembly.Instance(module,{env:{emscripten_resize_heap:()=>0,__assert_fail:()=>{throw Error('Local DSP assertion');},emscripten_memcpy_big:(d,s,n)=>{new Uint8Array(x.memory.buffer).copyWithin(d,s,s+n);return d;}}}).exports;
    x.emscripten_stack_init();x.__wasm_call_ctors();
    if(x.rnnoise_get_frame_size()!==480)throw Error('RNNoise frame size mismatch');
    this.x=x;this.state=x.rnnoise_create(0);this.i=x.malloc(480*4);this.o=x.malloc(480*4);
    if(!this.state||!this.i||!this.o)throw Error('RNNoise allocation failed');
    this.input=new Float32Array(x.memory.buffer,this.i,480);this.output=new Float32Array(x.memory.buffer,this.o,480);this.output.fill(0);this.k=0;
  }
  render(src,dst){let k=this.k;for(let j=0;j<dst.length;j++){
    this.input[k]=Math.max(-1,Math.min(1,src?src[j]:0))*32767;
    dst[j]=Math.max(-1,Math.min(1,this.output[k]/32767));
    if(++k===480){this.x.rnnoise_process_frame(this.state,this.o,this.i);k=0;}
  }this.k=k;}
  close(){if(!this.state)return;this.x.rnnoise_destroy(this.state);this.x.free(this.i);this.x.free(this.o);this.state=0;}
}
