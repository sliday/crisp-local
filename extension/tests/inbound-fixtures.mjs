export const key='11111111-2222-4333-8444-555555555555';
export const target={mode:'meet-inbound',tabId:8,room:'abc-defg-hij',streamId:key};
function event(){const fns=[]; return {addListener:fn=>fns.push(fn),emit:(...args)=>fns.forEach(fn=>fn(...args))};}
export function peer(sender={},streamId=key){const port={name:'crisp-inbound-v1:'+streamId,sender:{id:'fixture',url:'https://meet.google.com/abc-defg-hij?authuser=1',tab:{id:8},frameId:0,...sender},msgs:[],onMessage:event(),onDisconnect:event(),postMessage(m){this.msgs.push(m);},disconnect(){if(this.closed)return;this.closed=true;this.onDisconnect.emit();}};return port;}
export function clock(){let t=0, seq=0, jobs=new Map();return {now:()=>t,timer(fn,ms){jobs.set(++seq,{at:t+ms,fn});return seq;},cancel:id=>jobs.delete(id),advance(ms){const end=t+ms;while(true){const next=[...jobs].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;t=next[1].at;jobs.delete(next[0]);next[1].fn();}t=end;}};}
export const pcm=(v=0.25)=>({type:'pcm',data:Buffer.from(new Float32Array(4096).fill(v).buffer).toString('base64')});
