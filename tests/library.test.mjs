import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';
import http from 'node:http';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'crisp-library-'));
process.env.CRISP_HOME = path.join(tmp,"private #1's 100% ? home");
const {library,showLocal,deleteLocal,searchLibrary,openTurn} = await import('../lib/library.mjs');
const {init,create,meta,save,dir} = await import('../lib/store.mjs');
const {writePlayer} = await import('../lib/player.mjs');
const {serveNative,encode} = await import('../lib/native-bridge.mjs');
after(()=>fs.rm(tmp,{recursive:true,force:true}));
beforeEach(()=>fs.rm(process.env.CRISP_HOME,{recursive:true,force:true}));
const seg = (text,start=0) => ({text,start,end:start+1,key:'Remote',baseName:'Remote',track:'remote'});
async function player(id,segments,asId=id) {
  await writePlayer(dir(id),{id:asId,title:'Private title',segments,inputs:{},plan:{groups:{},turns:{}}});
}
const reviewFile = id => path.join(dir(id),'player.html');

test('private recording list and constrained local playback',async()=>{
  assert.deepEqual(await library(),[]); await init(); const {id}=await create('Consent test');
  assert.deepEqual((await library()).map(x=>[x.title,x.review]),[['Consent test',false]]);
  const calls=[], launch=(...args)=>calls.push(args);
  await showLocal(id,'folder',launch); await assert.rejects(showLocal(id,'review',launch));
  await assert.rejects(showLocal('../','folder',launch)); await fs.symlink('/etc/hosts',reviewFile(id));
  await assert.rejects(showLocal(id,'review',launch)); assert.equal(calls.length,1);
  const m=await meta(id); await save({...m,libraryTitle:'Microphone check'});
  assert.equal((await library())[0].title,'Microphone check'); assert.equal((await meta(id)).title,'Consent test');
  await save({...m,state:'needs_attention',phase:'transcription',error:'ASR returned no speech; original audio retained'});
  assert.equal((await library())[0].title,'No speech detected'); await save({...m,state:'reviewed'});
  assert.equal((await library())[0].title,'Consent test');
});

test('only displayed turns match, with literal case-insensitive queries and bounded context',async()=>{
  await init(); const m=await create('Consent test');
  const token = 'f'.repeat(64), text='skip '.repeat(100)+'[Plan.] </script> })({ '+ 'after '.repeat(100);
  await player(m.id,[seg(token),seg(text,12.25)]);
  await fs.writeFile(path.join(dir(m.id),'transcript.json'),JSON.stringify([seg('Raw only.')]));
  const {hits,limited}=await searchLibrary(' [PLAN.] ');
  assert.equal(limited,false); assert.equal(hits.length,1);
  const {snippet,...hit}=hits[0]; assert.ok(snippet.includes('[Plan.] </script> })({')); assert.ok(snippet.length<=192);
  assert.deepEqual(hit,{id:m.id,title:'Consent test',at:m.createdAt,index:1,start:12.25,review:true});
  assert.deepEqual(await searchLibrary('raw only'),{hits:[],limited:false});
  assert.deepEqual(await searchLibrary('.*'),{hits:[],limited:false}); assert.deepEqual(await searchLibrary('   '),{hits:[],limited:false});
  for(const q of [null,{},'x'.repeat(161)]) await assert.rejects(searchLibrary(q));
  const result=await searchLibrary('consent'); assert.deepEqual(result.hits,[{id:m.id,title:m.title,at:m.createdAt,index:null,start:null,snippet:m.title,review:true}]);
  assert.ok(!JSON.stringify(hits).includes(token));
});

test('open-turn returns only an encoded file URL with the correct one-based fragment',async()=>{
  await init(); const {id}=await create('Escaped path'); await player(id,[seg('a'),seg('b',2)]);
  const result=await openTurn(id,1), href=result.url, url=new URL(href);
  assert.deepEqual(result,{ok:true,url:href}); assert.equal(url.protocol,'file:');
  assert.equal(fileURLToPath(url),await fs.realpath(reviewFile(id))); assert.equal(url.hash,'#turn-2'); assert.equal(url.search,'');
  assert.match(href,/%23/); assert.match(href,/%3F/); assert.match(href,/%25/);
  for(const index of [null,'1',-1,2,1.1,Number.MAX_SAFE_INTEGER]) await assert.rejects(openTurn(id,index));
  for(const bad of [id+'\n','../'+id,{},null,'file:///etc/hosts']) await assert.rejects(openTurn(bad,0));
  await fs.writeFile(path.join(dir(id),'session.json'),JSON.stringify({id:randomUUID()}));
  await assert.rejects(openTurn(id,0));
});

test('titles survive missing, malformed, wrongly identified and pre-anchor reviews; no turn launches',async()=>{
  await init(); const ids=[];
  for(const kind of ['missing','broken','foreign','legacy','invalid']) {
    const m=await create('Degraded '+kind); ids.push(m.id); await save({...m,partial:true});
    if(kind==='missing') continue;
    if(kind==='broken') {await fs.writeFile(reviewFile(m.id),'<script>throw 1</script>');continue;}
    await player(m.id,kind==='invalid'?[seg('findme'),null]:[seg('findme')],kind==='foreign'?randomUUID():m.id);
    if(kind==='legacy') await fs.writeFile(reviewFile(m.id),(await fs.readFile(reviewFile(m.id),'utf8')).replace("r.id='turn-'+(i+1)","r.id='old-'+i"));
  }
  assert.equal((await searchLibrary('degraded')).hits.length,5);
  assert.deepEqual((await searchLibrary('findme')).hits,[]);
  for(const id of ids) await assert.rejects(openTurn(id,0));
});

test('symlinked session, metadata, or player never contributes private content',async()=>{
  await init(); const m=await create('Visible recording'); await player(m.id,[seg('Private needle')]);
  const peer=await create('Own fallback'); const folder=path.join(tmp,'outside'); await fs.mkdir(folder);
  const alias=randomUUID(); await fs.symlink(folder,dir(alias),'dir');
  await fs.writeFile(path.join(folder,'session.json'),JSON.stringify({...m,id:alias,title:'Leaked title'}));
  const second=await create('Untrusted'); await fs.unlink(path.join(dir(second.id),'session.json'));
  await fs.writeFile(path.join(folder,'outside.json'),JSON.stringify({...m,id:second.id,title:'Leaked metadata'}));
  await fs.symlink(path.join(folder,'outside.json'),path.join(dir(second.id),'session.json'));
  await fs.symlink(reviewFile(m.id),reviewFile(peer.id));
  assert.deepEqual((await searchLibrary('leaked')).hits,[]);
  assert.deepEqual((await searchLibrary('private needle')).hits.map(x=>x.id),[m.id]);
  assert.equal((await searchLibrary('own fallback')).hits[0].review,false);
  for(const id of [peer.id,alias]) await assert.rejects(openTurn(id,0));
});

test('recent calls, result count and player reads are capped; title matches survive caps',async()=>{
  await init(); const m=await create('Often x'); await player(m.id,Array.from({length:43},(_,i)=>seg('often '+i,i)));
  const r=await searchLibrary('often'); assert.equal(r.hits.length,40); assert.equal(r.limited,true); assert.equal(r.hits[0].index,null);
  const big=await create('Bigger title'); await fs.writeFile(reviewFile(big.id),''); await fs.truncate(reviewFile(big.id),5*1024*1024);
  const oversized=await searchLibrary('bigger'); assert.equal(oversized.limited,true); assert.equal(oversized.hits[0].index,null);
  await fs.rm(reviewFile(big.id)); await save({...m,createdAt:'2000-01-01T00:00:00.000Z'});
  for(let i=0;i<39;i++) await create('Newer call');
  assert.equal((await library()).length,40); assert.deepEqual(await searchLibrary('Often'),{hits:[],limited:true});
});

test('native search/open-turn are origin-gated and do not contact the receiver or expose paths on failure',async t=>{
  await init(); const m=await create('Searchable'); await player(m.id,[seg('Answer',5)]);
  const origin=`chrome-extension://${'a'.repeat(32)}/`, paths=[];
  const net=()=>{paths.push('network'); throw Error('Must not contact receiver');};
  t.mock.method(http,'get',net); t.mock.method(globalThis,'fetch',net);
  async function send(req,caller=origin){const replies=[]; await serveNative({expected:origin,origin:caller,input:Readable.from([encode(req)]),connect:net,
    output:new Writable({write(b,_,done){replies.push(JSON.parse(b.subarray(4))); done();}})});return replies[0];}
  assert.deepEqual(await send({op:'search',query:'answer'}),await searchLibrary('answer'));
  assert.deepEqual(await send({op:'search',query:'answer'},origin+'x'),{error:'Extension origin denied.'});
  assert.deepEqual(await send({op:'search',query:'answer',url:'https://example.test/'}),{error:'Unsupported native request.'});
  assert.deepEqual(await send({op:'open-turn',id:m.id,index:0}),await openTurn(m.id,0));
  assert.deepEqual(await send({op:'open-turn',id:m.id,index:0},origin+'x'),{error:'Extension origin denied.'});
  assert.deepEqual(await send({op:'open-turn',id:m.id,index:2}),{error:'This transcript turn is not ready to open.'});
  assert.deepEqual(await send({op:'search',query:{}}),{error:'Local recording search unavailable.'});
  assert.deepEqual(paths,[]);
});

test('deleteLocal and native delete-item remove only verified inactive UUID folders and reject symlinks or active calls',async()=>{
  await init();
  const active=await create('Live call');
  const stale=await create('Empty test');
  await save({...stale,state:'needs_attention'});
  const outside=path.join(tmp,'outside-keep'); await fs.mkdir(outside);
  const alias=randomUUID(); await fs.symlink(outside,dir(alias),'dir');

  await assert.rejects(deleteLocal(active.id)); // active recording protected
  await assert.rejects(deleteLocal(alias)); // symlink rejected
  await assert.rejects(deleteLocal('../'+stale.id)); // traversal rejected
  assert.ok((await fs.stat(outside)).isDirectory());

  const origin=`chrome-extension://${'a'.repeat(32)}/`;
  async function send(req,caller=origin){const replies=[]; await serveNative({expected:origin,origin:caller,input:Readable.from([encode(req)]),connect:()=>{throw Error('no net');},
    output:new Writable({write(b,_,done){replies.push(JSON.parse(b.subarray(4))); done();}})});return replies[0];}

  assert.deepEqual(await send({op:'delete-item',id:stale.id},origin+'x'),{error:'Extension origin denied.'});
  assert.deepEqual(await send({op:'delete-item',id:stale.id,extra:1}),{error:'Unsupported native request.'});
  assert.deepEqual(await send({op:'delete-item',id:active.id}),{error:'This local recording cannot be deleted right now.'});
  assert.deepEqual(await send({op:'delete-item',id:stale.id}),{ok:true,id:stale.id});
  assert.deepEqual((await library()).map(x=>x.id),[active.id]);
});
