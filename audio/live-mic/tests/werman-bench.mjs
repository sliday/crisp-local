// Generated reference + deterministic noise. Optionally add an existing, consented
// 48 kHz mono float32-LE speech reference (not shipped, never written or uploaded).
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const rate=48000, delay=1440;
function vowel() {
  const a=new Float32Array(4*rate); let phase=0;
  for(let i=0;i<a.length;i++) {
    const t=i/rate, f0=120+18*Math.sin(2*Math.PI*2.7*t);
    phase+=2*Math.PI*f0/rate;
    for(let k=1;k<=50;k++) {
      const f=k*f0, g=(center,width)=>Math.exp(-(((f-center)/width)**2));
      a[i]+=(.15/k+g(570,95)+.5*g(1550,160)+.27*g(2400,210))*Math.sin(k*phase)*.19*(.65+.35*Math.sin(2*Math.PI*4*t));
    }
  }
  return a;
}
function bench(label,ref,requireSpeech) {
  const lead=rate*2, length=Math.ceil((lead+ref.length+rate*2+delay)/960)*960;
  const input=new Float32Array(length); let seed=13;
  for(let i=0;i<length;i++) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    input[i]=(i>=lead && i<lead+ref.length ? ref[i-lead]*.75 : 0)+.022*Math.sin(2*Math.PI*180*i/rate)+.05*(seed/4294967296-.5);
  }
  const p=spawnSync('.build/werman/filter',[],{input:Buffer.from(input.buffer),maxBuffer:32*1024*1024});
  process.stderr.write(p.stderr??''); if(p.error) throw p.error; assert.equal(p.status,0);
  assert.equal(p.stdout.length,input.byteLength); const out=new Float32Array(p.stdout.buffer,p.stdout.byteOffset,length);
  let inputNoise=0,outputNoise=0,aa=0,bb=0,ab=0,active=0,weak=0;
  for(let i=rate;i<lead;i++) {inputNoise+=input[i]**2;outputNoise+=out[i+delay]**2;}
  for(let i=0;i+480<=ref.length;i+=480) {
    let x2=0,y2=0;
    for(let j=0;j<480;j++){const x=.75*ref[i+j],y=out[lead+i+j+delay]; x2+=x*x;y2+=y*y;ab+=x*y;}
    aa+=x2;bb+=y2;if(x2/480>.0001){active++;if(y2/x2<.04)weak++;}
  }
  const corr=ab/Math.sqrt(aa*bb),gain=20*Math.log10(ab/aa);
  console.log(`${label}: noise-only ${outputNoise===0?'digital zero':(10*Math.log10(inputNoise/outputNoise)).toFixed(2)+' dB attenuation'}; aligned correlation ${corr.toFixed(4)}; projected voice gain ${gain.toFixed(2)} dB; active 10ms frames below 20% reference RMS ${weak}/${active}.`);
  assert(outputNoise < .1*inputNoise); assert(active>0);
  if(requireSpeech) assert(corr>.65 && gain>-12 && gain<3,'speech-preservation check');
}
bench('Synthetic modulated vowel + hum/white noise',vowel(),true);
if(process.env.CRISP_SPEECH_F32) {
  const b=fs.readFileSync(process.env.CRISP_SPEECH_F32); assert(b.length%4===0 && b.length>=rate*4*2);
  bench('Supplied speech + identical noise',new Float32Array(b.buffer,b.byteOffset,Math.min(12*rate,b.length/4)),true);
}
