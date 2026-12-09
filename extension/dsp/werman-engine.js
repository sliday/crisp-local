// SPDX-License-Identifier: GPL-3.0-only
// No WASI filesystem or networking: libc probes see only EBADF, not a host implementation.
export class WermanFilter {
  constructor(module,{threshold=.85,hold=20,look=0}={}){
    if(!Number.isFinite(threshold)||threshold<0||threshold>1||!Number.isInteger(hold)||hold<20||hold>100||!Number.isInteger(look)||look<0||look>10)throw Error('Invalid Werman speech filter parameters');
    const deny=()=>8;const x=new WebAssembly.Instance(module,{wasi_snapshot_preview1:{fd_close:deny,fd_prestat_get:deny,fd_prestat_dir_name:deny,fd_seek:deny,fd_write:deny,proc_exit:()=>{throw Error('Werman module exited');}}}).exports;
    x._initialize();this.x=x;this.f=x.crisp_new();if(!this.f)throw Error('Werman allocation failed');this.input=new Float32Array(x.memory.buffer,x.crisp_in(this.f),1024);this.output=new Float32Array(x.memory.buffer,x.crisp_out(this.f),1024);this.threshold=threshold;this.hold=hold;this.look=look;this.delay=x.crisp_latency(look);
  }
  render(src,dst){let i=0;while(i<dst.length){const n=Math.min(1024,dst.length-i);for(let j=0;j<n;j++){const v=src?src[i+j]:0;this.input[j]=Number.isFinite(v)?Math.max(-1,Math.min(1,v)):0;}this.x.crisp_render(this.f,n,this.threshold,this.hold,this.look);for(let j=0;j<n;j++)dst[i+j]=Math.max(-1,Math.min(1,this.output[j]));i+=n;}}
  close(){if(this.f){this.x.crisp_delete(this.f);this.f=0;}}
}
