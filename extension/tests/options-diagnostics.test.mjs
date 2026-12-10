import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../options.js', import.meta.url), 'utf8');
const key = 'crispStartTrace';
const stage = 'widget-start';
const label = 'Record clicked in Meet';
const entry = (at = 1) => ({at, stage});
function fixture(sendMessage, items = []) {
  const nodes = new Map(), changed = [], native = [];
  const node = () => ({textContent:'', children:[], hidden:false,
    setAttribute(key, value) { this[key] = value; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  const get = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  let resolve, reject;
  const read = new Promise((ok, no) => {resolve = ok; reject = no;});
  const chrome = {storage:{onChanged:{addListener:fn => changed.push(fn)}, local:{get:async k => k === key ? read : {}}},
    runtime:{sendMessage, sendNativeMessage:async (_, m) => { native.push(m.op); return {items}; }}};
  const ready = vm.runInNewContext(`(async () => {${source}\n})()`, {chrome, document:{getElementById:get, createElement:node}});
  return {ready, get, native, resolve:value => resolve({[key]:value}), reject,
    event:(change, area = 'local') => changed.forEach(fn => fn(change, area)),
    rows:() => get('trace-list').children};
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('renders newest fixed labels with timestamps, not raw fields or unknown stages', async () => {
  const f = fixture();
  f.resolve([entry(5), {at:6, stage:'secret-room-id'}, {stage, at:'private-device'},
    {stage, at:8640000000000001}, {stage:'toString', at:6}, null,
    {...entry(7), name:'private-name', token:'private-token', audio:'private-audio'}]);
  await f.ready; await tick();
  assert.deepEqual(f.rows().map(n => n.children[0].dateTime), [7,5].map(at => new Date(at).toISOString()));
  assert.equal(f.rows()[0].children[1].trim(), label);
  assert.ok(f.rows()[0].children[0].textContent);
  assert.doesNotMatch(JSON.stringify(f.rows()), /secret|private|toString/);
  assert.deepEqual(f.native, ['library']); // Existing library load only.
});

test('local changes take precedence over a stale initial read and deletion clears the list', async () => {
  const f = fixture();
  f.event({[key]:{newValue:[entry(9)]}});
  f.resolve([entry(5)]); await f.ready; await tick();
  const newest = () => f.rows()[0].children[0].dateTime;
  assert.equal(newest(), new Date(9).toISOString());
  f.event({[key]:{newValue:[entry(10)]}}, 'sync');
  f.event({recordingDeviceId:{newValue:'private-device'}});
  assert.equal(newest(), new Date(9).toISOString());
  f.event({[key]:{oldValue:[entry(9)]}});
  assert.equal(f.rows().length, 0); assert.equal(f.get('trace-list').hidden, true);
  assert.match(f.get('trace-status').textContent, /No recording start steps/);
});

test('limits work and rendered entries for oversized, malformed or unavailable history', async () => {
  const f = fixture(); f.reject(Error('private error')); await f.ready; await tick();
  assert.equal(f.get('trace-status').textContent, 'Could not load recording diagnostics.');
  f.event({[key]:{newValue:'private content'}});
  assert.equal(f.rows().length, 0);
  f.event({[key]:{newValue:Array.from({length:300}, (_, i) => entry(i))}});
  assert.equal(f.rows().length, 80);
  assert.equal(f.rows()[0].children[0].dateTime, new Date(299).toISOString());
});

test('every fixed stage in the classic worker has a display label', async () => {
  // Read only the declaration: do not start a service worker or require browser APIs.
  const worker = await readFile(new URL('../worker.js', import.meta.url), 'utf8');
  const declaration = worker.match(/^const traceStages = [\s\S]*?;$/m)?.[0];
  assert.ok(declaration, 'Worker must declare its closed set of stages');
  const stages = Array.from(vm.runInNewContext(`${declaration}\ntraceStages`));
  assert.ok(stages.length);
  const f = fixture(); f.resolve(stages.map((s, at) => ({at, stage:s})));
  await f.ready; await tick();
  assert.equal(f.rows().length, stages.length);
  for (const row of f.rows()) {
    const text = row.children[1].trim();
    assert.ok(text && !stages.includes(text), 'Show a label rather than a stage ID');
  }
});

test('Check recorder is explicit, read-only and discloses only fixed status text', async () => {
  let response; const requests = [];
  const f = fixture(async m => { requests.push({...m}); if (response instanceof Error) throw response; return response; });
  f.resolve([]); await f.ready;
  assert.deepEqual(requests, []);
  const button = f.get('check-recorder'), result = f.get('check-result');
  const failure = 'Could not verify the background recorder.';
  for (const [phase, verified, unboundFailure, text] of [
    ['idle', true, false, 'Background recorder ready (idle).'],
    ['idle', false, false, 'Recorder not started yet.'],
    ['recording', true, false, 'Background recorder is recording.'],
    ['idle', false, true, failure], ['unavailable', false, false, failure],
    ['private phase', true, false, failure],
  ]) {
    response = {phase, verified, unboundFailure, detail:'private room'};
    await button.onclick(); assert.equal(result.textContent, text);
  }
  response = Error('private exception'); await button.onclick();
  assert.equal(result.textContent, failure); assert.equal(button.disabled, false);
  assert.equal(requests.length, 7);
  for (const req of requests) assert.deepEqual(req, {type:'crisp:diagnose-engine'});
  assert.deepEqual(f.native, ['library']);
});

test('library keeps sessions separate, names imports faithfully, and gates review actions on the file', async () => {
  const at='2026-12-08T17:09:34.915Z', title='Meet abc-defg-hij '+at;
  const f=fixture(undefined,[
    {id:'a',at,title,state:'reviewed',review:false},
    {id:'b',at,title,state:'reviewed',review:true,partial:true},
    {id:'c',at,title,imported:true,state:'queued',review:false},
    {id:'d',at,title,state:'ingested',review:true},
    {id:'e',at,title,state:'ingested',review:false},
  ]);
  f.resolve([]);await f.ready;
  const [a,b,c,d,e]=f.get('library').children[0].children[1].children;
  assert.equal(f.get('count').textContent,'5');assert.equal(a.children[1].children[1].textContent,'abc-defg-hij');
  assert.equal(c.children[1].children[1].textContent,title);assert.equal(a.children[2].children[0].textContent,'Review unavailable');
  assert.equal(b.children[2].children[0].textContent,'Partial recording');
  assert.equal(d.children[2].children[0].className,'badge ok');assert.equal(d.children[2].children[0].textContent,'Saved to private brain');
  assert.equal(e.children[2].children[0].className,'badge warn');assert.equal(e.children[2].children[0].textContent,'Review unavailable');
  assert.deepEqual(a.children[3].children.map(n=>n.textContent),['Show in Finder','Delete']);
  assert.deepEqual(b.children[3].children.map(n=>n.textContent),['Open review','Show in Finder','Delete']);
  await b.children[3].children[0].onclick();assert.deepEqual(f.native,['library','open-item']);
  // Two-step inline delete confirmation sends delete-item only after Confirm delete.
  a.children[3].children[1].onclick();
  assert.deepEqual(a.children[3].children.map(n=>n.textContent),['Confirm delete','Cancel']);
  a.children[3].children[1].onclick(); // Cancel restores buttons without native call
  assert.deepEqual(a.children[3].children.map(n=>n.textContent),['Show in Finder','Delete']);
  assert.deepEqual(f.native,['library','open-item']);
  a.children[3].children[1].onclick();
  await a.children[3].children[0].onclick();
  assert.deepEqual(f.native,['library','open-item','delete-item','library']);
});

test('noise filter guards invalid values and reports save confirmation or failure', async () => {
  let saved = null, fail = false;
  const nodes = new Map();
  const node = () => ({textContent:'', value:'', children:[], hidden:false, setAttribute(){}, append(...c){this.children.push(...c);}, replaceChildren(...c){this.children=c;}});
  const get = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const chrome = {
    storage: {
      onChanged: { addListener() {} },
      local: {
        get: async k => k === key ? {[key]:[]} : {noiseBackend:'unexpected'},
        set: async v => { if (fail) throw Error('quota'); saved = v; },
      },
    },
    runtime: { sendNativeMessage: async () => ({items:[]}) },
  };
  await vm.runInNewContext(`(async () => {${source}\n})()`, {chrome, document:{getElementById:get, createElement:node}});
  assert.equal(get('backend').value, 'werman');
  get('backend').value = 'werman-gentle';
  await get('backend').onchange();
  assert.deepEqual({...saved}, {noiseBackend:'werman-gentle'});
  assert.match(get('backend-status').textContent, /Filter saved/);
  fail = true;
  await get('backend').onchange();
  assert.match(get('backend-status').textContent, /Could not save/);
});
