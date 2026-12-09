import {test} from 'node:test';
import assert from 'node:assert/strict';
import '../inbound-playback.js';

// No browser, tab capture, audio device or local profile is used.
const ROOM='abc-defg-hij', t={tabId:7,room:ROOM}, me='a'.repeat(32), theirs='b'.repeat(32);
const own = {muted:true,reason:'extension',extensionId:me};
const user = {muted:true,reason:'user'}, foreign = {muted:true,reason:'extension',extensionId:theirs};
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};}
function storage(){const rows={};return {rows,get:async k=>({[k]:structuredClone(rows[k])}),set:async o=>Object.assign(rows,structuredClone(o)),remove:async k=>{delete rows[k];}};}
function fixture(){
  const local=storage(),session=storage();
  const f={calls:[],writes:[],tab:{id:t.tabId,url:'https://meet.google.com/'+ROOM,mutedInfo:{muted:false,reason:'user'}},
    s:{...t,phase:'recording',mode:'meet-inbound',remoteSources:1,takeoverEligible:true,monitoring:false,playbackId:'A'}};
  f.chrome={runtime:{id:me},storage:{session,local},tabs:{get:async id=>{if(id!==f.tab?.id)throw Error('No tab with id: '+id);return structuredClone(f.tab);},
    update:async(id,change)=>{assert.equal(id,f.tab.id);f.writes.push(change.muted);if(f.updateHook)await f.updateHook(change);f.tab.mutedInfo={...own,muted:change.muted};return structuredClone(f.tab);}}};
  f.monitor=async m=>{f.calls.push(m);if(f.monitorHook)await f.monitorHook(m);if(m.tabId===f.s.tabId && m.room===f.s.room && m.playbackId===f.s.playbackId && f.s.phase==='recording'){
    if(m.enabled){assert(f.tab.mutedInfo.muted && f.tab.mutedInfo.extensionId===me,'no monitor without owned mute');assert(!f.s.monitoring,'no duplicate connect');}
    f.s.monitoring=m.enabled;
  }return {...f.s};};
  f.boot=()=>f.h=globalThis.createInboundPlayback({chrome:f.chrome,monitor:f.monitor});f.boot();
  f.take=()=>f.h.take(t,{...f.s}); f.release=()=>f.h.release({...t,playbackId:f.s.playbackId});
  f.lease=()=>Object.values(session.rows)[0];f.backup=()=>Object.values(local.rows)[0];return f;
}
test('exact, ready receiver capture only; never touch native, custom/unknown sink or a pre-muted tab',async()=>{
  for(const delta of [{phase:'starting'},{phase:'idle'},{mode:'tab'},{mode:'desktop'},{playbackId:undefined},{tabId:8},{room:'xyz-defg-hij'},{remoteSources:0},{remoteSources:null},{takeoverEligible:false}]){
    const f=fixture();assert.equal(await f.h.take(t,{...f.s,...delta}),false);assert.deepEqual(f.calls,[]);assert.deepEqual(f.writes,[]);
  }
  for(const info of [user,foreign,own,{muted:true,reason:'capture'},undefined]){const f=fixture();f.tab.mutedInfo=info;assert.equal(await f.take(),false);await f.release();assert.deepEqual(f.calls,[]);assert.deepEqual(f.writes,[]);}
  for(const patch of [{url:undefined},{url:'https://meet.google.com.evil/'+ROOM},{pendingUrl:'https://example.test/'}]){const f=fixture();Object.assign(f.tab,patch);assert.equal(await f.take(),false);assert.deepEqual(f.writes,[]);}
});
test('ready -> owned exact-tab mute -> filtered monitor; duplicate take has one route; wrong room/release cannot touch it',async()=>{
  const f=fixture();assert.deepEqual(await Promise.all([f.take(),f.take()]),[true,true]);assert.deepEqual(f.writes,[true]);assert.deepEqual(f.lease().before,{muted:false,reason:'user'});
  assert.deepEqual(f.calls.map(x=>x.enabled),[false,true]);assert.equal(f.s.monitoring,true);
  for(const x of [{...t,room:'xyz-defg-hij'},{...t,tabId:8},{...t,playbackId:'prior'}])await f.h.release(x);
  assert.deepEqual(f.writes,[true]);await Promise.all([f.release(),f.release()]);assert.deepEqual(f.writes,[true,false]);assert.equal(f.s.monitoring,false);assert.equal(f.lease().step,'yielded');assert.equal(await f.take(),false);await f.h.reconcile({phase:'idle'});assert.equal(f.lease(),undefined);assert.equal(f.backup(),undefined);
});
test('ack lost after connect: confirm disconnect, then restore tab, and do not retry an uncertain session',async()=>{
  const f=fixture();f.monitorHook=async m=>{if(m.enabled){f.s.monitoring=true;throw Error('lost ACK');}};
  assert.equal(await f.take(),false);assert.deepEqual(f.calls.map(x=>x.enabled),[false,true,false]);assert.deepEqual(f.writes,[true,false]);assert.equal(f.s.monitoring,false);assert.equal(await f.take(),false);
});
test('disconnect transport failure retains retry authorization; reconcile retries interrupted release once',async()=>{
  const f=fixture();await f.take();f.monitorHook=async()=>{throw Error('lost transport');};await assert.rejects(f.release(),/lost transport/);
  assert.equal(f.lease().step,'releasing');assert.equal(f.tab.mutedInfo.muted,true);f.monitorHook=null;f.boot();await f.h.reconcile(()=>({...f.s}));assert.deepEqual(f.writes,[true,false]);assert.equal(f.s.monitoring,false);assert.equal(f.backup(),undefined);
});
test('capture restrictions, permissions or storage refusal never create a second source or an unowned unmute',async()=>{
  const a=fixture();a.updateHook=async()=>{throw Error('Cannot update mute state for captured tab');};assert.equal(await a.take(),false);assert.equal(a.s.monitoring,false);assert.equal(a.tab.mutedInfo.muted,false);
  const b=fixture();b.chrome.storage.local.set=async()=>{throw Error('quota');};await assert.rejects(b.take(),/quota/);assert.deepEqual(b.writes,[]);
  const c=fixture();c.chrome.storage.session.set=async()=>{throw Error('quota');};await assert.rejects(c.take(),/quota/);assert.deepEqual(c.writes,[]);c.boot();await c.h.reconcile({phase:'idle'});assert.equal(c.backup(),undefined);
});
test('restart preserves only a matching healthy lease; a replaced worker can unwind stopped or incomplete phases',async()=>{
  const f=fixture();await f.take();f.boot();assert.equal(await f.h.reconcile({...f.s}),true);assert.deepEqual(f.writes,[true]);assert.deepEqual(f.calls.map(x=>x.enabled),[false,true]);
  for(const step of ['prepared','enabling','active']){const g=fixture();await g.take();g.lease().step=step;g.s={phase:'idle'};g.boot();await g.h.reconcile(g.s);assert.deepEqual(g.writes,[true,false]);assert.equal(g.backup(),undefined);}
});
test('extension reload: recover from local-only write-ahead lease; never unmute a foreign mute or an orphan without a lease',async()=>{
  for(const info of [own,user,foreign]){const f=fixture();await f.take();f.tab.mutedInfo=info;f.chrome.storage.session=storage();f.boot();await f.h.reconcile({phase:'idle'});assert.deepEqual(f.writes,info===own?[true,false]:[true]);assert.equal(f.backup(),undefined);}
  const orphan=fixture();orphan.tab.mutedInfo=own;await orphan.h.reconcile({phase:'idle'});await orphan.release();assert.deepEqual(orphan.writes,[]);
});
test('user unmute or foreign takeover immediately yields, persists across worker suspension, and remains untouched at Stop',async()=>{
  for(const info of [{muted:false,reason:'user'},user,foreign]){const f=fixture();await f.take();f.tab.mutedInfo=info;await f.h.muted(7,info);assert.equal(f.s.monitoring,false);assert.deepEqual(f.writes,[true]);assert.equal(f.lease().step,'yielded');f.boot();await f.h.reconcile({...f.s});assert.equal(await f.take(),false);assert.deepEqual(f.writes,[true]);await f.release();assert.deepEqual(f.tab.mutedInfo,info);}
});
test('navigation during enable and concurrent Stop cancel pending work, including late successful monitor ACK',async()=>{
  const f=fixture(),entered=deferred(),resume=deferred();f.monitorHook=async m=>{if(m.enabled){entered.resolve();await resume.promise;}};
  const first=f.take(),duplicate=f.take();await entered.promise;f.tab.url='https://example.test/';const stop=f.release();resume.resolve();assert.deepEqual(await Promise.all([first,duplicate]),[false,false]);await stop;
  assert.deepEqual(f.writes,[true,false]);assert.equal(f.s.monitoring,false);await f.h.reconcile({phase:'idle'});assert.equal(f.lease(),undefined);
});
test('same room/new recording rejects stale result; late old release cannot unmute replacement',async()=>{
  const f=fixture(),old={...f.s};f.s.playbackId='B';assert.equal(await f.h.take(t,old),false);assert.deepEqual(f.writes,[]);
  assert.equal(await f.take(),true);await f.h.release(old);assert.equal(f.s.monitoring,true);assert.deepEqual(f.writes,[true]);await f.release();
});
test('eligibility loss and disconnect/removal release exact lease without duplicate or stranded mute',async()=>{
  const a=fixture();await a.take();a.s.takeoverEligible=false;await a.h.reconcile({...a.s});assert.deepEqual(a.writes,[true,false]);assert.equal(a.s.monitoring,false);
  const b=fixture();await b.take();b.tab=null;await b.h.removed(7);assert.equal(b.s.monitoring,false);assert.deepEqual(b.writes,[true]);assert.equal(b.lease(),undefined);
});

test('overlapping engine refresh reads status inside the queue, not a pre-connect snapshot',async()=>{
  const f=fixture(),entered=deferred(),resume=deferred();f.monitorHook=async m=>{if(m.enabled){entered.resolve();await resume.promise;}};
  const take=f.take();await entered.promise;let reads=0;const refreshed=f.h.reconcile(()=>{reads++;return {...f.s};});assert.equal(reads,0);resume.resolve();assert.equal(await take,true);assert.equal(await refreshed,true);assert.equal(reads,1);assert.deepEqual(f.writes,[true]);await f.release();
});
test('mute overridden during a pending enable yields instead of reacquiring or unmuting the user',async()=>{
  const f=fixture(),entered=deferred(),resume=deferred();const monitor=f.monitor;
  f.h=globalThis.createInboundPlayback({chrome:f.chrome,monitor:async m=>{const r=await monitor(m);if(m.enabled){entered.resolve();await resume.promise;}return r;}});
  const take=f.take();await entered.promise;f.tab.mutedInfo=user;const change=f.h.muted(7,user);resume.resolve();assert.equal(await take,false);await change;assert.equal(f.s.monitoring,false);assert.deepEqual(f.tab.mutedInfo,user);assert.deepEqual(f.writes,[true]);assert.equal(await f.take(),false);
});
test('Stop before first takeover vetoes delayed same-recording events but not a fresh recording in the same room',async()=>{
  const f=fixture();await f.release();const old={...f.s};assert.equal(await f.take(),false);assert.deepEqual(f.writes,[]);
  f.s.playbackId='B';await f.h.reconcile({...f.s});assert.equal(await f.take(),true);await f.h.release(old);assert.equal(f.s.monitoring,true);await f.release();
});
test('same-URL navigation vetoes a live route even though its tab still reports the old room',async()=>{
  const f=fixture();await f.take();await f.h.navigated(9);assert.equal(f.s.monitoring,true);await f.h.navigated(7);assert.equal(f.s.monitoring,false);assert.deepEqual(f.writes,[true,false]);assert.equal(await f.take(),false);await f.h.reconcile({phase:'idle'});assert.equal(f.lease(),undefined);
});
