// Actual MV3 worker and inbound port broker; Chrome, MAIN, native host and
// recorder transport are deterministic fakes. No profile or devices are used.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {inboundPorts} from '../inbound-source.js';
import {clock,peer} from './inbound-fixtures.mjs';
const src=await readFile(new URL('../worker.js',import.meta.url),'utf8');
const id='c'.repeat(32), ext=`chrome-extension://${id}/`, call='abc-defg-hij', other='abc-efgh-xyz', meet=`https://meet.google.com/${call}`;
const sender={id,frameId:0,documentId:'meet-doc',documentLifecycle:'active',url:meet,tab:{id:7}};
const turn=()=>new Promise(ok=>setImmediate(ok));
function deferred(){let done;return {p:new Promise(r=>done=r),done};}
function fixture(){
  const time=clock(),ports=inboundPorts({id},time),holds=new Map();
  const f={tabs:new Map([[7,{id:7,active:true,url:meet}],[8,{id:8,active:true,url:meet}]]),doc:sender.documentId,local:{},state:{phase:'idle'},engine:[],native:[],capture:[],contexts:[],opened:0,probes:[],hooks:[],relays:[],notes:[],tabUpdates:[],proof:{ok:true,expires:Date.now()+25000,signature:'A'.repeat(86)}};
  f.hold=k=>{const enter=deferred(),leave=deferred();holds.set(k,{enter,leave});return {entered:enter.p,release:leave.done};};
  f.handoffIO=[];f.restrictions=[];f.enginePolicy='meeting-two-sided-v1';f.admitted={room:call,includeMic:true,capturePolicy:'meeting-two-sided-v1'};f.focused=true;
  const gate=async k=>{if(f.throwAt===k)throw Error('private reason at '+k);const h=holds.get(k);if(h){holds.delete(k);h.enter.done();await h.leave.p;}};
  const event=k=>({addListener:fn=>{f[k]=fn;}});
  function link(key){
    const p=f.peer=peer({...sender,documentId:f.doc},key), post=p.postMessage;
    p.postMessage=m=>{post.call(p,m);if(m.type==='armed')queueMicrotask(()=>{if(!p.closed)p.onMessage.emit({type:'state',sources:0});});};
    ports.connect(p);
  }
  const chrome={runtime:{id,getURL:s=>ext+s,onMessage:event('listener'),onStartup:event('startup'),onInstalled:event('install'),getContexts:async filters=>f.contexts.filter(c=>(!filters.contextTypes||filters.contextTypes.includes(c.contextType))&&
      (!filters.documentUrls||filters.documentUrls.includes(c.documentUrl))&&(!filters.documentIds||filters.documentIds.includes(c.documentId))),
    sendNativeMessage:async(host,m)=>{assert.equal(host,'app.crisp_local.bridge');f.native.push(structuredClone(m));await gate(m.op);return m.op==='connect'?{token:'a'.repeat(64)}:f.proof;},openOptionsPage:async()=>f.opened++,
    sendMessage:async m=>{
      f.engine.push(structuredClone(m));
      if(m.op==='start'){
        f.handoff=false; if(f.engineReply)return {...f.engineReply};
        await gate('before-accept');
        f.state={phase:'starting',tabId:m.tabId,room:m.room,mic:false,elapsed:0};
        if(m.mode==='meet-inbound'){
          f.lease=ports.begin(m,{onState:n=>{f.state.remoteSources=n;},onPCM(){},onFault:()=>{f.notes.push('relay fault');}});
          if(f.latePort && f.armed===m.streamId)link(m.streamId);
          if(!f.peer || f.peer.closed)time.advance(5000);
          if(!await f.lease.ready){f.lease.release();return f.state={phase:'idle',tabId:m.tabId,room:m.room,outcome:'error'};}
          f.state.mode=m.mode;
        }
        await gate('accepted');
        if(f.state.phase==='starting')f.state={...f.state,phase:'recording',mic:m.includeMic,elapsed:12,token:'secret'};
        if(f.loseReply)throw Error('private transport error');
      }else if(m.op==='stop'&&f.state.tabId===m.tabId&&f.state.room===m.room){
        f.lease?.release();f.state={phase:'idle',tabId:m.tabId,room:m.room,elapsed:12,mic:false,outcome:'saved',detail:'secret'};
      }else if(m.op==='mic-off')f.state.mic=false;
      else if(m.op==='status')await gate('status');
      return {...f.state,capturePolicy:f.enginePolicy};}},
    offscreen:{createDocument:async()=>{f.contexts=[{contextType:'OFFSCREEN_DOCUMENT',documentId:'engine-doc',documentUrl:ext+'background-recorder.html'}];}},
    action:{onClicked:event('action'),setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},
    storage:{local:{setAccessLevel:async o=>{if(f.handoff)f.handoffIO.push('access');f.restrictions.push(o.accessLevel);await gate('access');},
      get:async k=>{if(f.handoff)f.handoffIO.push('get');if(k==='crispStartTrace')await gate('trace-load');return {...f.local};},
      set:async o=>{if(f.handoff)f.handoffIO.push('set');if(f.handoff||!o.crispStartTrace)time.advance(6000);if(o.crispStartTrace)await gate('trace-write');Object.assign(f.local,structuredClone(o));}}},
    tabCapture:{getMediaStreamId:async o=>{f.capture.push({...o});await gate('toolbar-stream');return 'toolbar-stream';}},
    scripting:{executeScript:async o=>{
      if(!o.args){assert.equal(o.world,'ISOLATED');assert.deepEqual([...o.target.frameIds],[0]);return [{frameId:0,documentId:f.doc}];}
      const [op,key,room,proof]=o.args;f.hooks.push(structuredClone({target:o.target,world:o.world,op,key,room,proof}));
      if(o.target.documentIds[0]!==f.doc)throw Error('Document gone');
      const api={start:async()=>{await gate('main');if(f.mainFailure)return {ok:false,error:f.mainFailure};
        assert.equal(f.armed,key);assert.deepEqual({...proof},{signature:f.proof.signature,expires:f.proof.expires});
        if(!f.latePort)link(key);f.handoff=true;return {ok:true,phase:'awaiting-relay'};},stop:()=>({ok:true})};
      const result=await vm.runInNewContext(`(${o.func})(...args)`,{args:o.args,__crispMeetInboundV1:api});
      return [{documentId:f.wrongResult?'old':f.doc,frameId:0,result}];}},
    windows:{get:async()=>({focused:f.focused})},
    tabs:{onRemoved:event('removed'),onUpdated:event('updated'),query:async()=>[...f.tabs.values()],update:async(i,m)=>f.tabUpdates.push([i,m]),get:async i=>f.tabs.get(i),sendMessage:async(i,m,o)=>{
      if(m.type==='crisp:admission'){if(o.documentId!==f.doc || f.missingWidget)throw Error('Missing document or receiver');return f.admitted;}
      if(m.type==='crisp:current-room'){f.probes.push([i,m.type,o.frameId]);return o.documentId ? (o.documentId===f.doc?call:null) : f.probe;}
      f.relays.push(structuredClone({i,m,o}));if(o.documentId!==f.doc)throw Error('Document gone');
      if(m.type==='crisp:inbound-arm'){await gate('arm');if(f.denyArm)return {ok:false};f.armed=m.key;return {ok:true};}
      if(m.type==='crisp:inbound-disarm'&&f.armed===m.key){f.armed=null;f.peer?.disconnect();}return {ok:true};}}};
  f.micRequests=0;
  vm.runInNewContext(src,{chrome,crypto:{randomUUID},
    importScripts(){assert.fail('Permission popup code must not load');},
    firstMicPermission(){++f.micRequests;throw Error('Independent mic must never be requested');}});
  f.send=(m,s=sender)=>new Promise(resolve=>{if(f.listener(m,s,resolve)!==true)resolve(undefined);});
  f.widget=(op,o={},s=sender)=>f.send({type:'crisp:widget',op,...o},s);
  f.start=(includeMic=true,s=sender)=>f.widget('start',{consent:true,includeMic},s);
  f.toolbar=()=>f.action(f.tabs.get(7));f.starts=()=>f.engine.filter(m=>m.op==='start'); return f;
}
test('idle, invalid consent and invalid senders cannot open an engine, sign or capture',async()=>{
  const f=fixture();assert.equal((await f.widget('status')).phase,'idle');
  for(const consent of [undefined,false,1,'true'])assert.equal((await f.widget('start',{consent,includeMic:true})).phase,'unavailable');
  for(const op of ['pair','stream','mic-on','focus','recover','cancel-intent'])assert.equal((await f.widget(op)).phase,'unavailable');
  for(const type of ['stream','badge','crisp:engine-refresh','crisp:engine','crisp:engine-verify'])assert.equal(await f.send({type,op:'start',target:7}),undefined);
  for(const s of [{...sender,frameId:1},{...sender,id:'foreign'},{...sender,url:'https://meet.google.com.evil.example/'+call},{...sender,tab:null}])assert.equal(await f.start(true,s),undefined);
  assert.equal((await f.start(true,{...sender,documentLifecycle:'cached'})).phase,'unavailable');assert.equal((await f.start(true,{...sender,documentId:undefined})).outcome,'error');
  assert.deepEqual(f.contexts,[]);assert.deepEqual(f.capture,[]);assert.deepEqual(f.native,[]);
});
test('one-click start signs and binds the sender tab, room, document, mic choice and fresh key; either port order works',async()=>{
  for(const latePort of [false,true]){
    const f=fixture();f.latePort=latePort;f.local.recordingDeviceId='user-selected';f.local.noiseBackend='bogus';
    const r=await f.widget('start',{consent:true,includeMic:true,tabId:8,documentId:'bad',room:other,token:'caller',streamId:'fake',noiseBackend:'classic',deviceId:'caller',mode:'desktop'});
    assert.deepEqual({...r},{phase:'recording',mic:true,elapsed:12,remoteSources:0});assert.deepEqual(f.capture,[]);
    const [m]=f.starts();assert.match(m.streamId,/^[\da-f-]{36}$/);assert.deepEqual(m,{type:'crisp:engine',op:'start',tabId:7,room:call,streamId:m.streamId,token:'a'.repeat(64),includeMic:true,noiseBackend:'werman',deviceId:'',mode:'meet-inbound',capturePolicy:'meeting-two-sided-v1'});
    assert.deepEqual(f.native,[{op:'connect'},{op:'authorize-inbound',room:call,key:m.streamId}]);assert.deepEqual(f.relays[0],{i:7,m:{type:'crisp:inbound-arm',room:call,key:m.streamId},o:{documentId:sender.documentId}});
    const h=f.hooks[0];assert.deepEqual(h.target,{tabId:7,documentIds:[sender.documentId]});assert.equal(h.world,'MAIN');assert.equal(h.key,m.streamId);assert.equal(h.room,call);assert.equal(h.proof.signature,f.proof.signature);assert.equal(f.peer.msgs[0].type,'armed');
    assert.equal((await f.widget('mic-off')).mic,false);assert.deepEqual({...await f.widget('stop')},{phase:'idle',elapsed:12,mic:false,outcome:'saved'});assert(f.peer.closed);assert.deepEqual(f.notes,[]);
  }
});
test('callers must supply an explicit boolean mic choice matching admission; custom devices and desktop capture are rejected',async()=>{
  const f=fixture();f.local.recordingDeviceId='private-device';
  for(const bad of [undefined,'true',1]){
    const r=await f.widget('start',{consent:true,includeMic:bad,deviceId:'external-mic',mode:'desktop'});assert.equal(r.phase,'unavailable');
  }
  for(const mic of [true,false]){
    f.admitted={room:call,includeMic:mic,capturePolicy:'meeting-two-sided-v1'};
    const r=await f.widget('start',{consent:true,includeMic:mic,deviceId:'external-mic',mode:'desktop'});assert.equal(r.phase,'recording');const m=f.starts().at(-1);
    assert.equal(m.includeMic,mic);assert.equal(m.deviceId,'');assert.equal(m.mode,'meet-inbound');await f.widget('stop');
  }
  assert.deepEqual(f.capture,[]);assert.equal(f.micRequests,0);const keys=f.starts().map(m=>m.streamId);assert.equal(new Set(keys).size,keys.length);
});
test('toolbar and widget share proof, document-bound relay and admitted mic choice',async()=>{
 for(const entry of ['widget','toolbar']){const f=fixture();f.local.recordingDeviceId='secret';
   assert.equal((await (entry==='toolbar'?f.toolbar():f.start(true))).phase,'recording');const [m]=f.starts();assert.equal(m.mode,'meet-inbound');assert.equal(m.includeMic,true);assert.equal(m.deviceId,'');
   assert.deepEqual(f.native,[{op:'connect'},{op:'authorize-inbound',room:call,key:m.streamId}]);assert.deepEqual(f.capture,[]);assert.equal(f.micRequests,0);assert.deepEqual(f.handoffIO,[]);
   assert.deepEqual(f.hooks.map(h=>h.op),['start']);assert.equal(f.relays[0].o.documentId,sender.documentId);
 }
});
test('refused, malformed, expired or unverified authority and missing relay fail closed with no fallback',async()=>{
  for(const why of ['signer','expired','too-far','malformed','bad-signature','observer-late','arm','wrong-document','wrong-result']){
    const f=fixture();if(why==='signer')f.proof={error:'private reason'};if(why==='expired')f.proof.expires=Date.now()-1;if(why==='too-far')f.proof.expires=Date.now()+60000;if(why==='malformed')f.proof.signature='x';if(why==='bad-signature')f.mainFailure='invalid-proof';if(why==='observer-late')f.mainFailure='observer-late';if(why==='arm')f.denyArm=true;if(why==='wrong-document')f.doc='new-doc';if(why==='wrong-result')f.wrongResult=true;
    const r=await f.start(true);assert.equal(r.outcome,'error',why);assert.doesNotMatch(r.detail,/private|signature|secret/);assert.deepEqual(f.starts(),[],why);assert.deepEqual(f.capture,[]);assert(!f.armed,why);if(f.peer)assert(f.peer.closed);
    if(['signer','expired','too-far','malformed'].includes(why))assert.equal(f.hooks.length,0);
    if(why==='wrong-document'){assert.equal(f.micRequests,0);assert.deepEqual(f.native,[]);}
  }
});
test('navigation, removal and Stop during signing cannot be inherited by a replacement call',async()=>{
  for(const action of ['remove','reload','stop']){
    const f=fixture(),g=f.hold('authorize-inbound'),p=f.start(true);await g.entered;
    if(action==='remove'){f.tabs.delete(7);await f.removed(7);}else if(action==='reload'){f.doc='replacement';await f.updated(7,{status:'loading'});}else assert.equal((await f.widget('stop')).phase,'idle');
    g.release();assert.equal((await p).phase,'idle');assert.deepEqual(f.starts(),[]);assert.deepEqual(f.capture,[]);assert.deepEqual(f.relays,[]);
  }
  for(const overrides of [{pendingUrl:meet},{active:false},{url:'https://meet.google.com/'+other}]){
    const f=fixture();Object.assign(f.tabs.get(7),overrides);await f.start(true);assert.equal(f.native.length,0);assert.deepEqual(f.starts(),[]);
  }
});
test('Stop before engine accepts Start, while opening audio, or after a lost reply cannot orphan a recording',async()=>{
  for(const stage of ['before-accept','accepted','lost-reply']){
    const f=fixture();if(stage==='lost-reply'){f.loseReply=true;assert.equal((await f.start(true)).outcome,'error');}
    else{const gate=f.hold(stage),pending=f.start(true);await gate.entered;assert.equal((await f.start(false)).phase,'starting');
      assert.equal((await f.widget('stop',{}, {...sender,documentId:'stale'})).phase,'unavailable');
      const stopped=await f.widget('stop');assert.equal(stopped.phase,'idle');assert(!f.armed);assert(f.peer.closed);gate.release();assert.equal((await pending).phase,'idle');}
    assert.equal(f.starts().length,1);assert.equal(f.state.phase,'idle');assert(f.engine.some(m=>m.op==='stop'&&m.tabId===7&&m.room===call));assert(f.peer.closed);assert(!f.armed);assert.deepEqual(f.capture,[]);
  }
});
test('Stop while duplicate start checks existing recorder status stops the original live recording',async()=>{
  const f=fixture();await f.start(true);await turn();const g=f.hold('status'),p=f.start(true);await g.entered;
  assert.equal((await f.widget('stop')).phase,'idle');g.release();await p;assert.equal(f.state.phase,'idle');assert.equal(f.starts().length,1);assert(f.peer.closed);
});
test('other calls and stale senders cannot operate a live engine; redacted URL probed in top frame',async()=>{
  const f=fixture();await f.toolbar();const second={...sender,tab:{id:8}};
  for(const op of ['status','mic-off','stop'])assert.equal((await f.widget(op,{},second)).phase,'other-call');assert.equal(f.state.phase,'recording');assert(!f.engine.some(m=>m.op==='stop'||m.op==='mic-off'));
  f.tabs.get(7).url=undefined;f.probe=other;assert.equal((await f.widget('stop')).phase,'unavailable');assert.deepEqual(f.probes.at(-1),[7,'crisp:current-room',0]);f.probe=call;assert.equal((await f.widget('status')).phase,'recording');
  f.tabs.get(7).pendingUrl='https://example.test/';assert.equal((await f.widget('stop')).phase,'unavailable');assert.equal(f.state.phase,'recording');
});
test('only allowlisted relay outcomes are disclosed; library opens trusted options only',async()=>{
  const f=fixture();await f.widget('library');assert.equal(f.opened,1);await f.start(true);await f.widget('stop');
  for(const [outcome,detail,expected] of [['saved','Meet audio relay lost. Recovered audio saved (incomplete recording).'],['pending','Meet audio relay lost. Incomplete audio is in the local outbox.'],['error','Meet audio relay unavailable.','Could not connect to this call’s audio. No recording started.'],['error','unexpected /private/path',null]]){
    Object.assign(f.state,{outcome,detail});assert.equal((await f.widget('status')).detail,expected===null?undefined:expected??detail);
  }
  f.tabs.get(7).url='https://meet.google.com/'+other;assert.equal((await f.widget('library')).phase,'unavailable');assert.equal(f.opened,1);
});

test('remote sources and tab mute notifications never enable monitoring or change tab playback',async()=>{
  const f=fixture();await f.start(true);Object.assign(f.state,{remoteSources:2,monitoring:false,takeoverEligible:true});
  const engineSender={id,url:ext+'background-recorder.html',documentId:'engine-doc'};
  await f.send({type:'crisp:engine-changed'},engineSender);await f.updated(7,{mutedInfo:{muted:true}});await turn();
  assert.equal((await f.widget('status')).remoteSources,2);await f.widget('stop');await turn();
  assert.deepEqual(f.tabUpdates,[]);assert(!f.engine.some(m=>m.op==='monitor'));assert.deepEqual(f.capture,[]);
});

const stages=f=>f.local.crispStartTrace.map(e=>e.stage);
test('trace remains metadata-only and bounded across starts; passive polling adds nothing',async()=>{
  const f=fixture();f.local.crispStartTrace=[{at:4,stage:'mic-check',url:meet},{at:'123',stage:'helper-ready'},{at:5,stage:'https://example.test/secret'},{at:-1,stage:'engine-start'},null];
  await f.widget('status');await f.widget('start',{consent:'yes',stage:'caller'});assert.equal(f.local.crispStartTrace.length,5);
  await f.start(true);await turn();assert.equal(f.restrictions[0],'TRUSTED_CONTEXTS');
  assert.deepEqual(stages(f),['mic-check','widget-start','document-check','offscreen-open','helper-connect','helper-ready','proof-request','relay-arm','main-start','main-ready','engine-start','engine-recording']);
  assert.deepEqual(f.local.crispStartTrace[0],{at:4,stage:'mic-check'});assert.deepEqual(f.handoffIO,[]);
  for(let i=0;i<8;i++){await f.widget('stop');await f.start(true);}
  await turn();assert.equal(f.local.crispStartTrace.length,80);
  for(const entry of f.local.crispStartTrace){assert.deepEqual(Object.keys(entry).sort(),['at','stage']);assert(Number.isSafeInteger(entry.at));assert(/^[a-z-]+$/.test(entry.stage));}
  const before=structuredClone(f.local.crispStartTrace);await f.widget('status');await f.widget('status');await turn();assert.deepEqual(f.local.crispStartTrace,before);assert.deepEqual(f.handoffIO,[]);
});
test('slow or inaccessible diagnostics never block the engine command or its reply',async()=>{
  for(const k of ['access','trace-load','trace-write']){
    const f=fixture(),g=f.hold(k),p=f.start();await g.entered;assert.equal((await p).phase,'recording',k);g.release();await turn();
    assert.deepEqual(f.handoffIO,[]);assert.equal(stages(f).at(-1),'engine-recording');
  }
  const f=fixture();f.throwAt='access';assert.equal((await f.start()).phase,'recording');await turn();assert.equal(f.local.crispStartTrace,undefined);
});
test('direct unbound and bound engine failures remain visible to the caller after clean idle polls',async()=>{
  for(const [detail,stage] of [['Meet audio relay handshake timed out.','relay-engine-timeout'],['Meet audio relay unavailable.','relay-handshake-failed'],['Browser audio did not start. Try recording again.','engine-audio-timeout'],['Local audio engine unavailable.','engine-failed'],['private /unexpected/error','engine-failed']]){
    for(const bound of [true,false]){
      const f=fixture();f.engineReply={phase:'idle',outcome:'error',detail,...(bound?{tabId:7,room:call}:{tabId:null,room:null})};
      const r=await f.start();assert.equal(r.phase,'idle');assert.equal(r.outcome,'error');assert.doesNotMatch(r.detail,/private|unexpected/);assert(r.detail);
      assert.deepEqual({...await f.widget('status')},{...r});assert.equal((await f.widget('status',{}, {...sender,tab:{id:8}})).outcome,undefined);
      await turn();assert.equal(stages(f).at(-1),stage);assert(!JSON.stringify(f.local.crispStartTrace).includes(detail));
    }
  }
});
test('exceptions and explicit pending-stop cancellation have fixed, distinct terminal stages',async()=>{
  for(const [k,stage] of [['connect','helper-failed'],['authorize-inbound','proof-failed'],['arm','relay-arm-failed'],['main','main-failed'],['before-accept','engine-no-reply']]){
    const f=fixture();f.throwAt=k;const r=await f.start();assert.equal(r.outcome,'error');assert.equal((await f.widget('status')).outcome,'error');await turn();assert.equal(stages(f).at(-1),stage);assert(!JSON.stringify(f.local.crispStartTrace).includes('private'));
  }
  const f=fixture(),g=f.hold('authorize-inbound'),p=f.start();await g.entered;await f.widget('stop');g.release();await p;await turn();assert.deepEqual(stages(f).slice(-2),['stop-pending','start-cancelled']);
});
test('top-level options alone can check engine status and current document without starting anything',async()=>{
  const f=fixture(),m={type:'crisp:diagnose-engine',tabId:99,op:'start'},opt={...sender,url:ext+'options.html'};
  for(const s of [sender,{...opt,frameId:2},{...opt,id:'foreign'},{...opt,url:opt.url+'?x'}])assert.equal(await f.send(m,s),undefined);
  assert.deepEqual({...await f.send(m,opt)},{phase:'idle',verified:false,unboundFailure:false,roomProbe:true});
  f.contexts=[{contextType:'OFFSCREEN_DOCUMENT',documentId:'engine-doc',documentUrl:ext+'background-recorder.html'}];
  f.state={phase:'idle',tabId:null,room:null,outcome:'error',detail:'private'};
  assert.deepEqual({...await f.send(m,opt)},{phase:'idle',verified:false,unboundFailure:true,roomProbe:true});
  f.state={phase:'idle'};assert.equal((await f.send(m,opt)).verified,true);assert(!f.engine.some(x=>x.op!=='status'));assert.deepEqual(f.native,[]);assert.deepEqual(f.capture,[]);assert.equal(f.local.crispStartTrace,undefined);
});
test('only the exact live offscreen document can verify, including Chromium tab id -1',async()=>{
  const f=fixture(),url=ext+'background-recorder.html',s={id,url,documentId:'engine-doc',tab:{id:-1},frameId:0},m={type:'crisp:engine-verify'};
  f.contexts=[{contextType:'OFFSCREEN_DOCUMENT',documentId:'engine-doc',documentUrl:url,tabId:-1,frameId:0}];
  assert.deepEqual({...await f.send(m,s)},{offscreen:true});assert.deepEqual({...await f.send(m,{...s,tab:undefined})},{offscreen:true});
  for(const counterfeit of [{...s,tab:{id:0}},{...s,frameId:1},{...s,url:ext+'options.html'},{...s,documentId:'other-doc'}])assert.notEqual((await f.send(m,counterfeit))?.offscreen,true);
  f.state={phase:'idle',tabId:null,room:null,outcome:'error',detail:'Local audio engine unavailable.'};assert.equal((await f.widget('status')).phase,'unavailable');
});
test('missing sender documentId requires exactly one same-URL context and never refreshes ambiguous senders',async()=>{
  const f=fixture(),url=ext+'background-recorder.html',s={id,url},row={contextType:'OFFSCREEN_DOCUMENT',documentId:'engine-doc',tabId:-1,documentUrl:url};
  for(const rows of [[],[{...row,contextType:'TAB'}],[{...row,tabId:12}],[{...row,documentId:''}],[{...row,documentUrl:ext+'other.html'}],[row,{...row,contextType:'TAB',tabId:3}],[row,{...row,contextType:'POPUP'}],[row,{...row,contextType:'TAB',frameId:2}]]){
    f.contexts=rows;for(const type of ['crisp:engine-verify','crisp:engine-changed','crisp:engine-refresh'])assert.deepEqual({...await f.send({type},s)},{});
  }
  assert.deepEqual(f.native,[]);f.contexts=[row];
  for(const impostor of [{...s,tab:{id:5}},{...s,frameId:2},{...s,id:'elsewhere'},{...s,url:ext+'options.html'},{...s,documentId:'wrong'},{...s,documentId:''}])assert(!((await f.send({type:'crisp:engine-refresh'},impostor))?.token));
  assert.deepEqual(f.native,[]);assert.equal((await f.send({type:'crisp:engine-verify'},s)).offscreen,true);assert.equal((await f.send({type:'crisp:engine-refresh'},s)).token,'a'.repeat(64));
});

test('lobby, old/missing admission listener, malformed choices and unfocused windows deny both entries before media or permission',async()=>{
  for(const entry of ['widget','toolbar'])for(const why of ['lobby','missing','legacy','old-version','wrong-room','nonboolean','background']){
    const f=fixture();
    if(why==='lobby')f.admitted=null;
    if(why==='old-version')delete f.admitted.capturePolicy;
    if(why==='missing')f.missingWidget=true;
    if(why==='legacy')f.admitted=call;
    if(why==='wrong-room')f.admitted.room=other;
    if(why==='nonboolean')f.admitted.includeMic='true';
    if(why==='background')f.focused=false;
    const r=await (entry==='toolbar'?f.toolbar():f.start(true));assert.equal(r.outcome,'error',entry+why);
    assert.equal(f.micRequests,0);assert.deepEqual(f.starts(),[]);assert.deepEqual(f.capture,[]);assert.deepEqual(f.native,[]);assert.deepEqual(f.contexts,[]);
  }
});
test('revoke admission, focus or document during setup: neither route can inherit prior authorization',async()=>{
  for(const [entry,gate] of [['widget','connect'],['widget','arm'],['toolbar','connect'],['toolbar','arm']]) {
    for(const revoke of ['lobby','replacement','focus']){
      const f=fixture(),g=f.hold(gate),p=entry==='toolbar'?f.toolbar():f.start(true);await g.entered;
      if(revoke==='lobby')f.admitted=null;
      if(revoke==='replacement')f.doc='next-document-same-url';
      if(revoke==='focus')f.focused=false;
      g.release();assert.equal((await p).outcome,'error',entry+gate+revoke);
      assert.deepEqual(f.starts(),[]);assert.equal(f.capture.length,0);
      assert(!f.hooks.some(h=>h.op==='start'));
      if(gate==='arm' && revoke==='replacement') {
        // The departed renderer is gone; its cleanup request must never target its replacement.
        assert(f.relays.some(r=>r.m.type==='crisp:inbound-disarm' && r.o.documentId===sender.documentId));
      } else assert(!f.armed);
    }
  }
});
test('unknown live mic is not reported off; loss of admission never blocks Stop',async()=>{
  const f=fixture();await f.toolbar();f.admitted=null;delete f.state.mic;
  assert.equal((await f.widget('status')).mic,null);f.state.mic='bogus';assert.equal((await f.widget('status')).mic,null);
  assert.equal((await f.widget('stop')).phase,'idle');assert.equal(f.state.outcome,'saved');
});
test('toolbar signing failure never falls back to tab audio or hardware',async()=>{
 const f=fixture();f.proof={ok:false};assert.equal((await f.toolbar()).outcome,'error');assert.equal(f.micRequests,0);assert.deepEqual(f.capture,[]);assert.deepEqual(f.starts(),[]);
});
test('lost admission or a mid-start mic choice flip cancels setup before starting',async()=>{
  const f=fixture();f.contexts=[{contextType:'OFFSCREEN_DOCUMENT',documentId:'engine-doc',documentUrl:ext+'background-recorder.html'}];
  const g=f.hold('status'),p=f.start(true);await g.entered;f.admitted=null;g.release();assert.equal((await p).outcome,'error');assert.equal(f.micRequests,0);assert.deepEqual(f.native,[]);assert.deepEqual(f.starts(),[]);
  for(const entry of ['widget','toolbar']){
    const a=fixture();a.admitted.includeMic=false;const g=a.hold('connect'),p=entry==='toolbar'?a.toolbar():a.start(false);await g.entered;a.admitted.includeMic=true;g.release();assert.equal((await p).outcome,'error');assert.deepEqual(a.starts(),[]);assert.equal(a.micRequests,0);
  }
});

test('current widget but legacy or unsupported idle engine must not authorize meeting audio on either route',async()=>{
 for(const entry of ['widget','toolbar'])for(const enginePolicy of [undefined,'unknown']){const f=fixture();f.enginePolicy=enginePolicy;const r=await (entry==='toolbar'?f.toolbar():f.start(true));assert.equal(r.outcome,'error');assert.deepEqual(f.starts(),[]);assert.deepEqual(f.native,[]);assert.deepEqual(f.capture,[]);assert.equal(f.micRequests,0);}
});

test('named Google Meet tab titles are forwarded as meetingTitle while code-only titles are omitted',async()=>{
 const f=fixture();f.tabs.set(7,{id:7,active:true,url:meet,title:'Meet - Weekly Architecture Sync'});
 assert.equal((await f.start(true)).phase,'recording');
 assert.equal(f.starts()[0].meetingTitle,'Weekly Architecture Sync');
 await f.widget('stop');
 const g=fixture();g.tabs.set(7,{id:7,active:true,url:meet,title:'Meet - '+call});
 assert.equal((await g.start(true)).phase,'recording');
 assert.equal('meetingTitle' in g.starts()[0],false);
});
