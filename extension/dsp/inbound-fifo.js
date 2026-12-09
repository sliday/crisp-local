// Mono Float32 at the AudioContext's 48 kHz clock. No allocation in process().
class InboundFIFO extends AudioWorkletProcessor {
  constructor() {
    super(); this.ring = new Float32Array(4096*3); this.read = 0; this.used = 0;
    this.port.onmessage = ({data})=>{
      if(data === 'clear'){ this.used=0; this.read=0; return; }
      if(!(data instanceof Float32Array) || data.length !== 4096) return;
      const cap = this.ring.length, excess = Math.max(0,this.used+data.length-cap);
      this.read = (this.read+excess)%cap; this.used -= excess;
      const pos = (this.read+this.used)%cap, head = Math.min(cap-pos,data.length);
      this.ring.set(data.subarray(0,head),pos); if(head < data.length) this.ring.set(data.subarray(head),0);
      this.used+=data.length; this.port.postMessage('ack');
    };
  }
  process(_inputs, outputs) {
    const out=outputs[0][0]; const count=Math.min(this.used,out.length);
    for(let i=0;i<count;i++){out[i]=this.ring[this.read]; this.read=(this.read+1)%this.ring.length;}
    this.used-=count; out.fill(0,count); return true;
  }
}
registerProcessor('crisp-inbound-fifo',InboundFIFO);
