import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const src = await fs.readFile(new URL('../meet-widget.js',import.meta.url),'utf8');
const meet = 'https://meet.google.com/abc-defg-hij', home = 'https://meet.google.com/';
const settle = () => new Promise(r=>setImmediate(r));
function deferred() { let resolve; const promise = new Promise(r=>{resolve=r;}); return {promise,resolve}; }
class E {
  constructor(tag,text='') { this.tag=tag; this.textContent=text; this.children=[]; this.handlers={}; this.dataset={}; this.style={setProperty(){}}; }
  get childNodes(){return this.children;}
  querySelectorAll(selector){assert.equal(selector,':scope > aside[data-crisp-local-widget="fixture"][aria-label="Crisp Local call recorder"]');return this.children.filter(n=>n.tag==='aside'&&n['data-crisp-local-widget']==='fixture'&&n['aria-label']==='Crisp Local call recorder');}
  setAttribute(k,v){this[k]=v;}
  addEventListener(n,f){this.handlers[n]=f;}
  removeEventListener(n,f){if(this.handlers[n]===f) delete this.handlers[n];}
  append(...xs){this.children.push(...xs);for(const x of xs){x.isConnected=true;x.parentElement=this;}}
  remove(){this.isConnected=false;if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(x=>x!==this);}
  attachShadow(opts){assert.equal(opts.mode,'closed');return this.shadow=new E('shadow');}
  click(trusted=true){return this.handlers.click?.({isTrusted:trusted,preventDefault(){},stopPropagation(){}});}
  getClientRects(){return this.hidden?[]:[{}];}
  checkVisibility(){return !this.hidden;}
}
function mock(url=meet,frame=false,inCall=true) {
  let tick,listener,fail,now=10000,state={phase:'idle'},overrides={};
  const msgs=[],doc=new E('document'),w=new E('window'),loc={href:url,get origin(){return new URL(this.href).origin;}};
  w.top=frame?{}:w; w.navigation=new E('navigation');
  doc.createElement=k=>new E(k); doc.documentElement=new E('html');doc.body=new E('body');doc.hidden=false;
  const homeButton=new E('button','Return to home screen'), rejoin=new E('button','Rejoin'), region=new E('section');
  doc.body.append(region);region.append(homeButton,rejoin); const joinButton=new E('button','Join now'),leaveButton=new E('button','Leave call');region.append(joinButton,leaveButton);joinButton.hidden=homeButton.hidden=rejoin.hidden=true;leaveButton.hidden=!inCall;
  // Model only the exit controls addressed by the widget's narrow XPath.
  doc.evaluate=(xpath,base)=>{let nodes=[];if(base===doc && xpath.includes('Join now'))nodes=[joinButton];else if(base===doc && xpath.includes('Leave call'))nodes=[leaveButton];else if(base===doc){assert.match(xpath,/Return to home screen/);nodes=[homeButton];}else if(base===region){assert.match(xpath,/Rejoin/);nodes=[rejoin];}return {snapshotLength:nodes.length,snapshotItem:i=>nodes[i]};};
  const rt={id:'fixture',getURL:p=>'chrome-extension://fixture/'+p,onMessage:{addListener:fn=>listener=fn,removeListener:fn=>{if(listener===fn)listener=null;}},async sendMessage(m){msgs.push({...m});if(fail)throw Error(fail);return overrides[m.op]?overrides[m.op]():state;}};
  const ctx=vm.createContext({location:loc,document:doc,window:w,chrome:{runtime:rt},XPathResult:{ORDERED_NODE_SNAPSHOT_TYPE:7}, Date:{now:()=>now},setInterval:f=>(tick=f,1),clearInterval(){tick=null;}});
  vm.runInContext(src,ctx);
  const tree=(x,visible)=>visible&&x.hidden?[]:[x,...(x.shadow?tree(x.shadow,visible):[]),...x.children.flatMap(n=>tree(n,visible))];
  const all=visible=>tree(doc.documentElement,visible).filter(x=>x.tag!=='style');
  return {doc,w,loc,rt,msgs,homeButton,rejoin,joinButton,leaveButton,reinject:()=>vm.runInContext(src,ctx),fail:x=>{fail=x;},
    probe:(s,type='crisp:current-room')=>{let r;listener?.({type},s,x=>r=x);return r;},ops:()=>msgs.map(m=>m.op),
    tick:async()=>{now+=3000;await tick?.();},set:x=>{state=x;},respond:(op,fn)=>{overrides[op]=fn;},
    btn:t=>all(false).find(x=>x.tag==='button'&&x.textContent===t),mic:()=>all(false).find(x=>x.tag==='input'),
    text:()=>all(true).map(x=>x.textContent).filter(Boolean).join(' ')};
}

test('only top-frame canonical Meet rooms get controls; SPA leaves unmount without sending a command from a different room',async()=>{
  for(const [url,frame] of [[home,false],[meet+'/not-a-room',false],['https://meet.google.com.evil.example/abc-defg-hij',false],[meet,true]]){
    const a=mock(url,frame);await settle();assert.equal(a.doc.documentElement.children.length,0);assert.deepEqual(a.ops(),[]);
  }
  const a=mock();await settle();const record=a.btn('Record');a.loc.href=home;record.click();await a.w.navigation.handlers.currententrychange();
  assert.equal(a.doc.documentElement.children.length,0);assert.deepEqual(a.ops(),['status']);
  a.loc.href=meet;await a.tick();assert.match(a.text(),/Ready/);assert.deepEqual(a.ops(),['status','status']);
});
test('Record requires a trusted click, toggles Mic: On/Off explicitly, and supports compact Hide/Open when idle',async()=>{
 const a=mock();await settle();assert.match(a.text(),/Record only if everyone agrees/);assert.equal(a.btn('Mic: On').hidden,false);
 a.btn('Hide').click();assert.equal(a.btn('Record').hidden,true);assert.equal(a.btn('Open').hidden,false);
 a.btn('Open').click();assert.equal(a.btn('Record').hidden,false);
 a.btn('Mic: On').click();assert.equal(a.btn('Mic: Off').hidden,false);
 a.btn('Record').click(false);assert.deepEqual(a.ops(),['status']);
 const wait=deferred();a.respond('start',()=>wait.promise);a.btn('Record').click();a.btn('Record').click();await a.tick();assert.match(a.text(),/Starting.*Waiting for meeting audio/);assert.equal(a.btn('Cancel start').hidden,false);assert.doesNotMatch(a.text(),/\bREC\b/i);
 assert.deepEqual(a.msgs[1],{type:'crisp:widget',op:'start',consent:true,includeMic:false,capturePolicy:'meeting-two-sided-v1'});assert.equal(a.msgs.length,2);wait.resolve({phase:'starting'});await settle();assert.match(a.text(),/Starting/);
});
test('confirmed remote-track count and live mic status show accurately; Mic off sends mic-off',async()=>{
  const a=mock();await settle();for(const [remoteSources,expected] of [[0,'Waiting for a remote audio track.'],[1,'1 remote audio track connected.'],[2,'2 remote audio tracks connected.'],[0,'Waiting for a remote audio track.']]){
    a.set({phase:'recording',mic:true,elapsed:0,remoteSources});await a.tick();assert(a.text().includes(expected));assert.match(a.text(),/REC 0:00.*Mic on \+ other participants/);assert.equal(a.btn('Mic off').hidden,false);
    if(remoteSources)assert.doesNotMatch(a.text(),/Waiting for/);else assert.doesNotMatch(a.text(),/connected/);
  }
  a.set({phase:'recording',mic:false,elapsed:5,remoteSources:1});await a.tick();assert.equal(a.btn('Mic off').hidden,true);assert.match(a.text(),/Other participants only\. Your mic is off/);
  for(const remoteSources of [undefined,null,'0',-1,65]){a.set({phase:'recording',mic:false,remoteSources});await a.tick();assert.doesNotMatch(a.text(),/remote audio track|0:00/i);}
  a.set({phase:'starting',remoteSources:0});await a.tick();assert.doesNotMatch(a.text(),/remote audio track|\bREC\b/);
});
test('pending start can be cancelled and a stale reply cannot resurrect REC',async()=>{
 const a=mock();await settle();const wait=deferred();a.respond('start',()=>wait.promise);a.btn('Record').click();const halt=a.btn('Cancel start');halt.click(false);assert(!a.ops().includes('stop'));const stop=deferred();a.respond('stop',()=>stop.promise);halt.click();await settle();assert.match(a.text(),/Requesting stop/);assert.doesNotMatch(a.text(),/Saving|Saved/);stop.resolve({phase:'stopping'});await settle();assert.match(a.text(),/Saving/);assert.equal(a.ops().filter(x=>x==='stop').length,1);wait.resolve({phase:'recording',elapsed:76});await settle();assert.doesNotMatch(a.text(),/\bREC\b/);
});
test('saved locally, delivery pending and failure are distinct; arbitrary errors are not displayed',async()=>{
  const a=mock();await settle();for(const [outcome,title] of [['saved','Saved locally'],['pending','Delivery pending'],['error','Recording failed']]){
    a.set({phase:'idle',outcome,detail:'secret URL or participant name'});await a.tick();assert(a.text().includes(title));assert(!a.text().includes('secret'));assert.equal(a.btn('Recordings').hidden,false);
    if(outcome==='saved'){a.btn('Recordings').click();await settle();assert.equal(a.ops().at(-1),'library');assert(a.text().includes(title));}
  }
  for(const [outcome,detail] of [
    ['error','Rejoin this Meet once to enable the updated Record button.'],['error','Could not connect to this call’s audio. No recording started.'],
    ['error','Local helper unavailable. Open Crisp Local on this Mac, then try Record again.'],
    ['saved','Recovered audio saved (incomplete recording).'],['saved','Meet audio relay lost. Recovered audio saved (incomplete recording).'],
    ['pending','Meet audio relay lost. Incomplete audio is in the local outbox.']]) {
    a.set({phase:'idle',outcome,detail});await a.tick();if(outcome==='saved'){assert.match(a.text(),/Partial recording saved/);assert.equal(a.btn('New recording').hidden,false);}else if(outcome==='pending'){assert.match(a.text(),/Partial audio pending/);}else assert(a.text().includes(detail));
  }
  a.set({phase:'idle',outcome:'error',detail:'Recovered audio saved (incomplete recording).'});await a.tick();assert.doesNotMatch(a.text(),/Recovered audio/);
  a.fail('sensitive backend details');await a.tick();assert.match(a.text(),/will retry/);assert(!a.text().includes('sensitive'));
  a.fail(null);a.set({phase:'recording',elapsed:12,mic:true});await a.tick();assert.match(a.text(),/REC 0:12/);
  a.fail('Extension context invalidated.');await a.tick();assert.match(a.text(),/Widget disconnected.*refresh this Meet tab/);assert.doesNotMatch(a.text(),/\bREC\b|mic on/);
  const before=a.ops();a.btn('Stop').click();a.btn('Record').click();await a.tick();assert.deepEqual(a.ops(),before);
});
test('auto-stop requires actual visible exit controls, not mere visibility changes, leave clicks, or synthetic pagehide',async()=>{
  const a=mock();await settle();a.set({phase:'recording',elapsed:25});await a.tick();a.doc.hidden=true;await a.doc.handlers.visibilitychange();
  a.w.handlers.pagehide({isTrusted:false});a.homeButton.hidden=false;await a.tick();assert(!a.ops().includes('stop'));
  a.rejoin.hidden=false;a.respond('stop',()=>({phase:'stopping'}));await a.tick();assert.equal(a.ops().at(-1),'stop');assert.match(a.text(),/Saving/);
  a.set({phase:'idle',outcome:'saved'});a.doc.hidden=false;await a.tick();await a.tick();assert.equal(a.btn('New recording').hidden,true);assert(!a.ops().includes('start'));
  a.homeButton.hidden=a.rejoin.hidden=true;await a.tick();assert.equal(a.btn('New recording').hidden,false);assert.equal(a.ops().filter(x=>x==='stop').length,1);
});
test('trusted document departure stops only the current or starting call',async()=>{
  for(const [phase,expected] of [['idle',null],['recording','stop'],['starting','stop'],['other-call',null]]){
    const a=mock();await settle();a.set({phase});await a.tick();const count=a.msgs.length;a.w.handlers.pagehide({isTrusted:true});await settle();
    assert.deepEqual(a.ops().slice(count),expected?[expected]:[]);
  }
});
test('fresh room only for worker probes; expired old-room replies do not alter a newly mounted widget',async()=>{
  const a=mock(),worker={id:'fixture',url:'chrome-extension://fixture/worker.js'};await settle();assert.equal(a.probe(worker),'abc-defg-hij');
  for(const s of [{...worker,tab:{id:3}},{...worker,id:'external'},{...worker,url:meet},{...worker,documentId:'other'}])assert.equal(a.probe(s),undefined);
  const w=deferred();a.respond('start',()=>w.promise);a.btn('Record').click();a.loc.href=home+'xyz-abcd-efg';await a.tick();assert.equal(a.probe({id:'fixture'}),'xyz-abcd-efg');w.resolve({phase:'recording',mic:true,elapsed:10});await settle();assert.match(a.text(),/Ready/);assert.doesNotMatch(a.text(),/\bREC\b/);
  a.loc.href=home;assert.equal(a.probe(worker),null);
});
test('install/declarative race creates only one widget and retires only marked empty orphan hosts',async()=>{
  const a=mock(home);await settle();const root=a.doc.documentElement;
  const hosts=[new E('aside'),new E('aside'),new E('aside')];for(const e of hosts){e.setAttribute('aria-label','Crisp Local call recorder');root.append(e);}
  for(const e of hosts.slice(1))e.setAttribute('data-crisp-local-widget','fixture');hosts[1].append(new E('div'));
  a.loc.href=meet;await a.tick();assert(hosts[0].isConnected);assert(hosts[1].isConnected);assert(!hosts[2].isConnected);
  const widget=root.children.at(-1),before=a.ops();a.reinject();await settle();assert.equal(root.children.length,3);assert.equal(root.children.at(-1),widget);assert.deepEqual(a.ops(),before);
  widget.remove();a.rt.id=undefined;await a.tick();assert.equal(root.children.length,2);
});
test('lost start reply shows unknown status with an available Stop, not an idle Record or false REC',async()=>{
  const a=mock();await settle();a.fail('temporary channel loss');a.btn('Record').click();await settle();
  assert.match(a.text(),/Status unavailable/);assert.doesNotMatch(a.text(),/\bREC\b|Ready/);assert.equal(a.btn('Stop').hidden,false);assert.equal(a.btn('Record').hidden,true);
  a.fail(null);a.set({phase:'stopping'});a.btn('Stop').click();await settle();assert.match(a.text(),/Saving/);
});
test('stale status poll cannot overwrite a newer confirmed recording',async()=>{
  const a=mock();await settle();const poll=deferred();a.respond('status',()=>poll.promise);const oldTick=a.tick();
  a.set({phase:'recording',mic:false,elapsed:1,remoteSources:0});a.btn('Record').click();await settle();poll.resolve({phase:'idle'});await oldTick;
  assert.match(a.text(),/REC 0:01.*Stop/);assert.equal(a.ops().filter(x=>x==='start').length,1);
});
test('unknown phases never create controls or imply a successful recording',async()=>{
  const a=mock();await settle();for(const phase of ['unexpected','saved','requestingStart',null]){
    a.set({phase});await a.tick();assert.match(a.text(),/Status unavailable/);assert.doesNotMatch(a.text(),/Saved locally|Ready|Requesting start/);
    assert.equal(a.btn('Record').hidden,true);assert.equal(a.btn('Cancel'),undefined);
  }
});

test('lobby blocks even a stale Record click and admission never auto-records; solo calls can start',async()=>{
 const a=mock();await settle();a.joinButton.hidden=false;a.leaveButton.hidden=true;a.btn('Record').click();await settle();assert(!a.ops().includes('start'));assert.equal(a.btn('Record').hidden,true);assert.equal(a.text(),'');
 a.joinButton.hidden=true;await a.tick();assert.equal(a.btn('Record').hidden,true);a.leaveButton.hidden=false;await a.tick();assert.equal(a.btn('Record').hidden,false);assert(!a.ops().includes('start'));
 a.btn('Record').click();await settle();assert.equal(a.ops().filter(x=>x==='start').length,1);
});

test('no visible widget on an unrecognized or loading lobby, no flash of Record, no start until visible admission',async()=>{
 const a=mock(meet,false,false);assert.equal(a.text(),'');await settle();assert.equal(a.text(),'');a.btn('Record').click();assert(!a.ops().includes('start'));
 a.leaveButton.hidden=false;await a.tick();assert.match(a.text(),/Ready/);assert(!a.ops().includes('start'));
 a.leaveButton.hidden=true;a.btn('Record').click();await settle();assert.equal(a.text(),'');assert(!a.ops().includes('start'));
});
test('missing hang-up control never hides Stop for a live recording',async()=>{
 const a=mock();await settle();a.set({phase:'recording',mic:true,elapsed:12});await a.tick();a.leaveButton.hidden=true;await a.tick();assert.match(a.text(),/REC 0:12.*Stop/);assert(!a.ops().includes('stop'));
});

test('admission replies only to worker, for a visible joined document, with the two-sided policy and current mic choice',async()=>{
 const a=mock(), worker={id:'fixture',url:'chrome-extension://fixture/worker.js'}, ask=(s=worker)=>a.probe(s,'crisp:admission');await settle();
 assert.deepEqual({...ask()},{room:'abc-defg-hij',includeMic:true,capturePolicy:'meeting-two-sided-v1'});
 a.btn('Mic: On').click();assert.deepEqual({...ask()},{room:'abc-defg-hij',includeMic:false,capturePolicy:'meeting-two-sided-v1'});
 assert.equal(ask({...worker,tab:{id:3}}),undefined);a.doc.hidden=true;assert.equal(ask(),null);a.doc.hidden=false;
 a.joinButton.hidden=false;assert.equal(ask(),null);a.joinButton.hidden=true;a.homeButton.hidden=a.rejoin.hidden=false;assert.equal(ask(),null);
 assert.deepEqual(a.ops(),['status']);
});

test('terminal receipt survives confirmed exit AND unrecognized post-call screens, is dismissible, and never starts from end screen or lobby',async()=>{
 for(const outcome of ['saved','pending','error']){
  const a=mock();await settle();a.set({phase:'recording',mic:false});await a.tick();a.leaveButton.hidden=true;a.homeButton.hidden=a.rejoin.hidden=false;
  a.respond('stop',()=>({phase:'stopping'}));await a.tick();a.set({phase:'idle',outcome});await a.tick();
  assert.match(a.text(),/Recordings Dismiss/);assert.doesNotMatch(a.text(),/New recording/);
  a.btn('Dismiss').click(false);assert.match(a.text(),/Dismiss/);a.btn('Dismiss').click();await a.tick();assert.equal(a.text(),'');assert(!a.ops().includes('start'));
 }
 // Even if Meet changes its post-call DOM so endScreen() does not match, receipt stays visible until dismissed!
 const noExitDom=mock();await settle();noExitDom.set({phase:'recording',mic:true});await noExitDom.tick();
 noExitDom.leaveButton.hidden=true;noExitDom.set({phase:'idle',outcome:'saved'});await noExitDom.tick();
 assert.match(noExitDom.text(),/Saved locally.*Recordings Dismiss/);assert.equal(noExitDom.btn('New recording').hidden,true);
 // Returning to a lobby with Join button hides the receipt cleanly.
 noExitDom.joinButton.hidden=false;await noExitDom.tick();assert.equal(noExitDom.text(),'');
 const cold=mock(meet,false,false);await settle();cold.homeButton.hidden=cold.rejoin.hidden=false;cold.set({phase:'idle',outcome:'saved'});await cold.tick();assert.equal(cold.text(),'');
});
test('unconfirmed state on first poll in an admitted call offers Stop, never Start',async()=>{
 const a=mock();a.fail('temporary');await settle();await a.tick();assert.equal(a.btn('Stop').hidden,false);assert.equal(a.btn('Record').hidden,true);assert.match(a.text(),/Capture may still be active/);
});
test('status dot is aria-hidden and card exposes data-partial only for incomplete outcomes',async()=>{
 const a=mock();await settle();
 const card=a.doc.documentElement.children[0].shadow.children[1];
 const mark=card.children[0].children[0];
 assert.equal(mark['aria-hidden'],'true');
 assert.equal(card.dataset.partial,'false');
 a.set({phase:'idle',outcome:'saved',detail:'Recovered audio saved (incomplete recording).'});await a.tick();
 assert.equal(card.dataset.partial,'true');
 a.set({phase:'idle',outcome:'saved'});await a.tick();
 assert.equal(card.dataset.partial,'false');
});
