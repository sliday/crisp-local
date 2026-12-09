import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const src=await readFile(new URL('../options.js',import.meta.url),'utf8');
const id='12345678-0000-0000-0000-000000000001';
const hit={id,title:'Example',at:'2026-01-01',index:0,start:0,review:true,snippet:'A literal [bracket].'};
const url=`file:///private/local/sessions/${id}/player.html#turn-1`;
async function ui(reply){
  const nodes=new Map(),calls=[],opened=[];
  const make=()=>({value:'',children:[],append(...v){this.children.push(...v)},replaceChildren(...v){this.children=v},setAttribute(){},setCustomValidity(v){this.validity=v},reportValidity(){},focus(){this.focused=true}});
  const get=id=>{if(!nodes.has(id))nodes.set(id,make());return nodes.get(id)};
  const chrome={storage:{local:{get:async()=>({})},onChanged:{addListener(){}}},runtime:{sendNativeMessage:async(_,q)=>{calls.push(q);return q.op==='library'?{items:[]}:reply(q)}},tabs:{create:async({url})=>opened.push(url)}};
  await vm.runInNewContext(`(async()=>{${src}\n})()`,{document:{getElementById:get,createElement:make},chrome,URL});
  const input=get('search-query');const type=v=>{input.value=v;input.oninput()};const submit=()=>get('library-search').onsubmit({preventDefault(){}});
  return {get,type,submit,calls,opened,button:()=>get('search-results').children[0].children[1].children[0]};
}
test('only explicit submission searches; turn zero opens the verified local fragment in this browser',async()=>{
 const f=await ui(q=>q.op==='search'?{hits:[hit]}:{ok:true,url});f.type('  [bracket]  ');assert.equal(f.calls.length,1);await f.submit();assert.equal(f.calls[1].query,'[bracket]');await f.button().onclick();assert.equal(f.calls[2].index,0);assert.deepEqual(f.opened,[url]);f.get('clear-search').onclick();assert.equal(f.get('recent-recordings').hidden,false);assert.equal(f.get('search-query').focused,true);
});
test('rejects external URLs, remote file shares, wrong sessions and wrong turns',async()=>{
 for(const dest of ['https://example.invalid/',url.replace('file:///','file://other/'),url.replace(id,'different'),url.replace('#turn-1','#turn-2')]){const f=await ui(q=>q.op==='search'?{hits:[hit]}:{ok:true,url:dest});f.type('example');await f.submit();await f.button().onclick();assert.deepEqual(f.opened,[]);assert.match(f.get('search-status').textContent,/Could not open/);}
});
test('a previous query cannot overwrite edits or a cleared view',async()=>{let finish;const f=await ui(()=>new Promise(r=>finish=r));f.type('one');const running=f.submit();f.type('two');finish({hits:[hit]});await running;assert.equal(f.get('search-results').hidden,true);assert.equal(f.get('recent-recordings').hidden,false);assert.equal(f.get('search-status').textContent,'');});
test('search results format machine-generated Meet titles cleanly while preserving custom titles',async()=>{
  const meetHit={...hit,title:'Meet abc-defg-hij 2026-12-08T17:09:34.915Z'};
  const namedHit={...hit,id:'12345678-0000-0000-0000-000000000002',title:'Quarterly Planning'};
  const f=await ui(()=>({hits:[meetHit,namedHit]}));
  f.type('plan');await f.submit();
  const rows=f.get('search-results').children;
  assert.equal(rows[0].children[0].children[1].textContent,'Meet · abc-defg-hij');
  assert.equal(rows[1].children[0].children[1].textContent,'Quarterly Planning');
});
