// Controller window only. There is deliberately no command to start capture or turn on the mic.
export function registerWidgetControl(target,state,micOff,stop){
  const runtime=chrome.runtime,worker=runtime.getURL('worker.js');
  runtime.onMessage.addListener((m,s,reply)=>{
    if(m?.type!=='crisp:controller-read-control'||!Number.isInteger(target)||target<0||m.target!==target||s.id!==runtime.id||s.tab||s.documentId||(s.url&&s.url!==worker))return;
    if(!['status','mic-off','stop'].includes(m.op))return;
    const apply=()=>{
      const cur=state();
      if(m.op==='mic-off'&&cur.phase==='recording'&&cur.mic)micOff();
      if(m.op==='stop'&&cur.phase==='recording')void stop();
      reply(m.op==='status'?cur:state());
    };
    if(m.ticket){
      // A missing sender URL alone proves nothing. The broker binds its one-use
      // ticket to this extension document, tab, window, target and operation.
      runtime.sendMessage({type:'crisp:confirm-control',ticket:m.ticket,target,op:m.op})
        .then(ok=>{if(ok===true)apply();else reply();},()=>reply());return true;
    }
    if(s.url===worker)apply();
  });
}
