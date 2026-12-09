// Real service-worker source, fake MV3 runtime. No Chrome/profile/media/network.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
const src = await fs.readFile(new URL('../../extension/worker.js',import.meta.url),'utf8');
const manifest = JSON.parse(await fs.readFile(new URL('../../extension/manifest.json',import.meta.url),'utf8'));
const id='a'.repeat(32), ext=`chrome-extension://${id}/`, room='abc-defg-hij', meet=`https://meet.google.com/${room}`;
const ctx={contextType:'OFFSCREEN_DOCUMENT',documentId:'engine-doc',documentUrl:ext+'background-recorder.html'};
const idle=()=>({phase:'idle',tabId:null,room:null,elapsed:0,mic:false});
const tick=()=>new Promise(ok=>setImmediate(ok));
function deferred(){let done;return {p:new Promise(ok=>{done=ok;}),done};}
const isolatedFiles=['inbound-relay.js','meet-widget.js'];
const copy=value=>JSON.parse(JSON.stringify(value));
async function waitFor(condition,label){
  for(let i=0;i<100;i++){if(condition())return;await tick();}
  assert.fail('Worker did not reach '+label);
}
function fixture() {
  const f={session:{},local:{},tabs:new Map([[7,{id:7,url:meet,active:true}]]),contexts:[],created:[],captured:[],commands:[],badges:[],native:0,perms:0,options:0,probes:[],injected:[],queries:[],state:idle(),token:'b'.repeat(64),grant:true};
  Object.assign(f,{focus:true,admitted:{room,includeMic:false,capturePolicy:'meeting-two-sided-v1'},permissionChecks:[],authorizations:[],relays:[],hooks:[],proof:{ok:true,expires:Date.now()+10000,signature:Buffer.alloc(64,7).toString('base64url')},armResult:{ok:true},hookResult:{ok:true}});
  const event=k=>({addListener:fn=>{f[k]=fn;}});
  const store=d=>({get:async()=>({...d}), set:async o=>Object.assign(d,o), remove:async a=>{for(const k of [].concat(a)) delete d[k];}});
  const chrome={runtime:{id,getURL:n=>ext+n,onInstalled:event('install'),onStartup:event('startup'),onMessage:event('message'),openOptionsPage:async()=>f.options++,getContexts:async filter=>f.contexts.filter(c=>filter.documentUrls.includes(c.documentUrl)&&filter.contextTypes.includes(c.contextType)&&(!filter.documentIds||filter.documentIds.includes(c.documentId))),
    sendNativeMessage:async(host,m)=>{assert.equal(host,'app.crisp_local.bridge');
      if(m.op==='authorize-inbound'){f.authorizations.push({...m});return f.proof;}
      assert.deepEqual({...m},{op:'connect'});f.native++;if(f.nativeGate)await f.nativeGate.p;return {token:f.token};},
    sendMessage:async m=>{f.commands.push({...m});assert.equal(m.type,'crisp:engine');if(m.op==='start'){f.state={phase:'starting',tabId:m.tabId,room:m.room,elapsed:0,mic:false};if(f.startGate)await f.startGate.p;if(f.state.phase==='starting') f.state={...f.state,phase:'recording',mic:m.includeMic,elapsed:1};}if(m.op==='stop'&&f.state.tabId===m.tabId&&f.state.room===m.room)f.state={...f.state,phase:'idle',outcome:'saved',mic:false};if(m.op==='mic-off')f.state={...f.state,mic:false};return {...f.state,capturePolicy:'meeting-two-sided-v1',secret:'never forward'};}},
    storage:{session:store(f.session),local:{...store(f.local),setAccessLevel:async o=>{assert.deepEqual({...o},{accessLevel:'TRUSTED_CONTEXTS'});f.perms++;}}},
    windows:{get:async()=>({focused:f.focus})},
    tabs:{onRemoved:event('removed'),onUpdated:event('updated'),get:async target=>{if(!f.tabs.has(target))throw Error('Closed');return f.tabs.get(target);},query:async o=>{f.queries.push(o.url);return [...f.tabs.values()];},sendMessage:async (target,m,o)=>{if(m.type==='crisp:admission'){
        f.probes.push(copy({target,...o}));if(o.documentId!==f.sender.documentId)throw Error('Document closed');return f.admitted;
      }if(m.type==='crisp:current-room'){
        f.probes.push(copy({target,...o}));
        if(o.documentId){
          if(target!==f.sender.tab.id||o.documentId!==f.sender.documentId)throw Error('Document closed');
          return room;
        }
        return f.probe; // Redacted URL: frame-targeted probes do not know the room by default.
      }
      f.relays.push(copy({target,m,o}));return m.type==='crisp:inbound-arm'?f.armResult:{ok:true};}},
    scripting:{executeScript:async o=>{if(o.files){f.injected.push(copy(o));return [];}
      if(o.world==='ISOLATED'){assert.deepEqual([...o.target.frameIds],[0]);return [{documentId:f.sender.documentId,frameId:0,result:null}];}
      f.hooks.push(copy(o));return [{documentId:f.sender.documentId,frameId:0,result:f.hookResult}];}},
    action:{onClicked:event('click'),setBadgeText:async o=>f.badges.push(o.text),setBadgeBackgroundColor:async()=>{}},
    offscreen:{createDocument:async o=>{assert.equal(f.contexts.length,0);f.created.push({...o});f.contexts=[ctx];}},
    tabCapture:{getMediaStreamId:async o=>{f.captured.push({...o});if(!f.grant)throw Error('activeTab grant needed');return 'synthetic-stream';}}};
  f.boot=()=>{
    const env={chrome,crypto:{randomUUID},importScripts(){assert.fail('No microphone permission code may be loaded');},firstMicPermission(t){f.permissionChecks.push(t.documentId);throw Error('Unexpected hardware request');}};
    return vm.runInNewContext(src,env);
  }; f.boot();
  f.send=(m,s)=>new Promise(resolve=>{if(f.message(m,s,resolve)!==true)resolve(undefined);});
  f.sender={id,frameId:0,tab:{id:7},url:meet,documentId:'call-doc'};
  f.widget=(op,args={},s=f.sender)=>f.send({type:'crisp:widget',op,...args},s);
  f.starts=()=>f.commands.filter(c=>c.op==='start'); return f;
}
test('manifest: Chrome 116+, direct toolbar and shortcut, early MAIN observer and isolated controls only in top-frame Meet, no broad tab/desktop or external access',()=>{
  assert(Number(manifest.minimum_chrome_version)>=116); assert.equal(manifest.action.default_popup,undefined);assert(manifest.commands._execute_action); assert.equal(manifest.externally_connectable,undefined);
  for(const p of ['activeTab','offscreen','scripting','nativeMessaging'])assert(manifest.permissions.includes(p));for(const p of ['tabs','desktopCapture','tabCapture'])assert(!manifest.permissions.includes(p));
  assert.deepEqual([...manifest.host_permissions].sort(),['http://127.0.0.1/*','https://meet.google.com/*']);
  assert.equal(manifest.background.service_worker,'worker.js');
  const topFrame={matches:['https://meet.google.com/*'],all_frames:false};
  assert.deepEqual(manifest.content_scripts,[
    {...topFrame,js:['meet-authority.js','meet-inbound.js'],world:'MAIN',run_at:'document_start'},
    {...topFrame,js:isolatedFiles,world:'ISOLATED',run_at:'document_idle'}
  ]);
});
test('toolbar uses only exact document-bound, signed meeting audio with no hardware permission',async()=>{
 const f=fixture();f.local.noiseBackend='werman-gentle';f.local.recordingDeviceId='private-device';await f.click(f.tabs.get(7));await tick();
 assert.equal(f.created.length,1);assert.deepEqual([...f.created[0].reasons],['USER_MEDIA']);assert.equal(f.created[0].url,'background-recorder.html');assert.deepEqual(f.captured,[]);
 const key=f.starts()[0].streamId;assert.deepEqual(f.starts(),[{type:'crisp:engine',op:'start',tabId:7,room,streamId:key,token:f.token,includeMic:false,noiseBackend:'werman-gentle',deviceId:'',mode:'meet-inbound',capturePolicy:'meeting-two-sided-v1'}]);
 assert.deepEqual(f.authorizations,[{op:'authorize-inbound',room,key}]);assert.deepEqual(f.permissionChecks,[]);assert.equal(f.badges.at(-1),'REC');
 await f.click(f.tabs.get(7));assert.equal(f.starts().length,1);assert.deepEqual(f.captured,[]);
});
test('irrelevant toolbar calls do nothing; pending navigation and inactive/redacted mismatches cannot grant capture',async()=>{
  const f=fixture();for(const url of ['https://meet.google.com.evil.example/'+room,'http://meet.google.com/'+room,'https://meet.google.com/','https://meet.google.com/'+room+'foo','https://meet.google.com/'+room+'/unrelated'])await f.click({id:7,url});
  for(const tab of [{id:7,url:meet,active:false},{id:7,url:meet,active:true,pendingUrl:'https://example.test/'},{id:7,active:true}]){f.tabs.set(7,tab);await f.click({id:7,url:meet});}
  assert.equal(f.captured.length,0);assert.equal(f.native,0);assert.equal(f.created.length,0);
});
test('navigation while native pairing is pending prevents engine start and media ID acquisition',async()=>{
  const f=fixture();f.nativeGate=deferred();const p=f.click(f.tabs.get(7));await waitFor(()=>f.native,'native pairing');await f.updated(7,{status:'loading'});f.nativeGate.done();await p;assert.deepEqual(f.captured,[]);assert.equal(f.starts().length,0);
});
test('removal while engine start pending issues bound stop before start replies; no false REC',async()=>{
  const f=fixture();f.startGate=deferred();const p=f.click(f.tabs.get(7));await waitFor(()=>f.starts().length,'engine start');assert(!f.badges.some(Boolean));f.tabs.delete(7);await f.removed(7);assert.equal(f.state.phase,'idle');assert.equal(f.commands.find(c=>c.op==='stop').tabId,7);f.startGate.done();await p;await tick();assert(!f.badges.some(Boolean));
});
test('worker wake derives badge and controls from engine, stops live session on navigation even after restart',async()=>{
  const f=fixture();f.contexts=[ctx];f.state={phase:'recording',tabId:7,room,elapsed:55,mic:true};f.boot();await tick();assert.equal(f.badges.at(-1),'MIC');assert.equal((await f.widget('status')).mic,true);
  await f.updated(42,{status:'loading'});assert.equal(f.state.phase,'recording');await f.updated(7,{url:'https://example.test/'});await tick();assert.equal(f.state.phase,'idle');assert.equal(f.badges.at(-1),'');assert.equal(f.native,0);
});
test('cold recovery does not pair without pending rows; only actual offscreen document can obtain refreshed token',async()=>{
  const f=fixture();await f.startup();assert(f.commands.some(c=>c.op==='recover'&&!('token' in c)));assert.equal(f.native,0);const s={id,url:ctx.documentUrl,documentId:ctx.documentId};
  for(const bad of [{...s,documentId:'imposter'},{...s,tab:{id:7}},{...s,id:'foreign'},f.sender]){assert.equal((await f.send({type:'crisp:engine-refresh'},bad))?.token,undefined);}
  assert.equal(f.native,0);assert.equal((await f.send({type:'crisp:engine-verify'},s)).offscreen,true);assert.equal((await f.send({type:'crisp:engine-verify'},{...s,documentId:'bogus'})).offscreen,undefined);assert.equal((await f.send({type:'crisp:engine-refresh'},s)).token,f.token);f.token='c'.repeat(64);assert.equal((await f.send({type:'crisp:engine-refresh'},s)).token,f.token);
  f.contexts=[];f.local.crispUsedOutbox=true;await f.widget('status');await tick();assert.equal(f.commands.filter(c=>c.op==='recover').length,2);
});
test('only install/update reinject isolated top frame and lock local storage to trusted contexts',async()=>{
  const f=fixture();f.tabs.set(8,{id:8,url:'https://meet.google.com/'});f.tabs.set(9,{id:9,url:'https://meet.google.com.evil.example/'});f.local.token='obsolete';await f.install({reason:'chrome_update'});assert.deepEqual(f.queries,[]);
  for(const reason of ['install','update'])await f.install({reason});assert.equal(f.perms,3);assert.equal(f.local.token,undefined);assert.deepEqual(f.injected,[7,8,7,8].map(tabId=>({target:{tabId,frameIds:[0]},world:'ISOLATED',files:isolatedFiles})));assert.equal(f.native,0);assert.deepEqual(f.captured,[]);
});
test('missed engine notifications and document loss cannot leave a false live badge after a status poll',async()=>{
  const f=fixture();await f.click(f.tabs.get(7));await tick();assert.equal(f.badges.at(-1),'REC');f.contexts=[];f.state=idle();assert.equal((await f.widget('status')).phase,'idle');await tick();assert.equal(f.badges.at(-1),'');assert.equal(f.native,1);
});
test('an unavailable helper fails both routes without acquiring audio or showing a live badge',async()=>{
  const f=fixture();f.token='';
  for(const start of [()=>f.click(f.tabs.get(7)),()=>f.widget('start',{consent:true,includeMic:false})]){
    const error=await start();assert.equal(error.phase,'idle');assert.equal(error.outcome,'error');assert.equal((await f.widget('status')).outcome,'error');
  }
  await tick();assert(!f.badges.some(Boolean));assert.deepEqual(f.captured,[]);assert.deepEqual(f.authorizations,[]);assert.deepEqual(f.starts(),[]);
});
test('unavailable toolbar admission does not start capture; widget can then record with no tab grant',async()=>{
  const f=fixture();f.grant=false;f.admitted=null;
  const denied=await f.click(f.tabs.get(7));assert.equal(denied.phase,'idle');assert.equal(denied.outcome,'error');
  assert.deepEqual(f.captured,[]);assert.deepEqual(f.starts(),[]);assert.deepEqual(f.authorizations,[]);f.admitted={room,includeMic:false,capturePolicy:'meeting-two-sided-v1'};
  const result=await f.widget('start',{consent:true,includeMic:false});await tick();
  assert.equal(result.phase,'recording');assert.equal(result.mic,false);assert.equal(result.secret,undefined);
  assert.deepEqual(f.captured,[]);assert.equal(f.badges.at(-1),'REC');assert.equal(f.starts().length,1);
  const [m]=f.starts();assert.equal(m.mode,'meet-inbound');assert.equal(m.tabId,7);assert.equal(m.room,room);assert.equal(m.includeMic,false);
  const key=m.streamId;assert.match(key,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.deepEqual(f.authorizations,[{op:'authorize-inbound',room,key}]);
  assert.deepEqual(f.relays,[{target:7,m:{type:'crisp:inbound-arm',room,key},o:{documentId:f.sender.documentId}}]);
  assert.deepEqual(f.hooks,[{target:{tabId:7,documentIds:[f.sender.documentId]},world:'MAIN',args:['start',key,room,{expires:f.proof.expires,signature:f.proof.signature}]}]);
});
test('stale document cannot authorize a replaced document at the same URL; valid admission honors mic choice',async()=>{
  const f=fixture(),args={consent:true,includeMic:true};
  f.admitted={room,includeMic:true,capturePolicy:'meeting-two-sided-v1'};
  const stale={...f.sender,documentId:'replaced-doc'};
  const denied=await f.widget('start',args,stale);
  assert.equal(denied.phase,'idle');assert.equal(denied.outcome,'error');
  assert.deepEqual(f.probes,[{target:7,documentId:stale.documentId}]);assert.deepEqual(f.permissionChecks,[]);
  assert.equal(f.native,0);assert.deepEqual(f.created,[]);assert.deepEqual(f.starts(),[]);
  const live=await f.widget('start',args);assert.equal(live.phase,'recording');assert.equal(live.mic,true);
  assert.deepEqual(f.permissionChecks,[]);assert.deepEqual(f.captured,[]);
});
test('missing inbound authorization or a late MAIN observer never falls back to tabCapture or shows a live badge',async()=>{
  for(const unavailable of ['proof','observer']){
    const f=fixture();if(unavailable==='proof')f.proof={ok:false};else f.hookResult={ok:false,error:'observer-late'};
    const r=await f.widget('start',{consent:true,includeMic:false});await tick();
    assert.equal(r.phase,'idle');assert.equal(r.outcome,'error');assert.equal((await f.widget('status')).outcome,'error');
    assert.deepEqual(f.starts(),[]);assert.deepEqual(f.captured,[]);assert(!f.badges.some(Boolean));
    if(unavailable==='proof'){assert(!f.relays.some(x=>x.m.type==='crisp:inbound-arm'));assert(!f.hooks.some(x=>x.args[0]==='start'));}
    else {assert.match(r.detail,/rejoin/i);const {key}=f.authorizations[0];assert(f.relays.some(x=>x.m.type==='crisp:inbound-disarm'&&x.m.key===key&&x.o.documentId===f.sender.documentId));}
  }
});
