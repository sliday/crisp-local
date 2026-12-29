// Runs the real review page in a headless browser with its own empty profile. No sound is played.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makePlayer } from '../lib/player.mjs';
import { writeWav } from '../tools/test-harness/signal.mjs';

const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(existsSync);

// Appends a script to the page under the page's own nonce and returns the JSON it leaves in the title.
async function inPage(dir, script, hash = '') {
  const html = await fs.readFile(path.join(dir, 'player.html'), 'utf8');
  const nonce = /script nonce="([0-9a-f]{32})"/.exec(html)[1];
  const page = path.join(dir, 'probe.html');
  await fs.writeFile(page, html.replace('</script></html>', `</script><script nonce="${nonce}">(async()=>{const out=[];try{${script}}catch(e){out.push(String(e))}document.title='RESULT'+JSON.stringify(out)+'END'})()</script></html>`));
  const child = spawn(chrome, ['--headless=new', '--mute-audio', '--disable-gpu', '--no-first-run', `--user-data-dir=${path.join(dir, 'profile')}`,
    '--virtual-time-budget=4000', '--dump-dom', `file://${page}${hash}`], { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  const limit = setTimeout(() => child.kill('SIGKILL'), 12000);  // a normal exit writes the stored position to disk
  for await (const chunk of child.stdout) text += chunk;
  clearTimeout(limit);
  const hit = /<title>RESULT(.*?)END/.exec(text);
  assert.ok(hit, 'the page did not finish');
  return JSON.parse(hit[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
}

test('J, K, L and Space control playback, typing does not, and the position is remembered', { skip: !chrome && 'no Chrome', timeout: 60000 }, async t => {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'crisp-keys-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  writeWav(path.join(dir, 'remote.wav'), new Float32Array(48000 * 60), 48000);
  const id = '11111111-2222-4333-8444-555555555555';
  await makePlayer(dir, { id, title: 'Call', createdAt: '2026-12-08T17:09:34.915Z', inputs: { remote: 'remote.wav' } },
    [[0, 20], [20, 32], [32, 50]].map(([start, end]) => ({ start, end, text: 'Hello team.', speaker: 'Speaker 1', track: 'remote', speakerId: 'remote-01' })));
  const setup = `
    const a=document.querySelector('audio'),calls=[];
    a.play=()=>{calls.push('play');return Promise.resolve();};
    // Real seeks take real time, which the browser's test clock does not wait for.
    let time=0;Object.defineProperty(a,'currentTime',{get:()=>time,set:v=>{time=v;a.dispatchEvent(new Event('seeked'));}});
    if(a.readyState<1)await new Promise(r=>a.addEventListener('loadedmetadata',r,{once:true}));
    const key=(k,on=document.body,more={})=>{const e=new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...more});on.dispatchEvent(e);return e.defaultPrevented;};
    const at=()=>Math.round(a.currentTime);`;
  assert.deepEqual(await inPage(dir, `${setup}
    out.push(at());key('l');out.push(at());key('L');out.push(at());key('j');out.push(at());
    key('k');key(' ');out.push(calls.length);
    const q=document.querySelector('#query');out.push(key('l',q),key('k',document.body,{metaKey:true}),key(' ',document.querySelector('#copy-md')),at(),calls.length);`), [0, 15, 30, 15, 2, false, false, false, 15, 2]);
  assert.deepEqual(await inPage(dir, `${setup}out.push(at(),calls.length);`), [15, 0], 'reopened at the same moment, still paused');
  assert.deepEqual(await inPage(dir, `${setup}for(let i=0;i<5;i++)key('l');out.push(at());`), [60]);
  assert.deepEqual(await inPage(dir, `${setup}out.push(at());`), [0], 'a finished recording starts from the beginning');
  assert.deepEqual(await inPage(dir, `${setup}
    for(const k of [']',']',']','[','['])key(k),out.push(at());a.currentTime=25;key('[');out.push(at(),calls.length);
    for(const k of ['>','>','<','<','<','<'])key(k),out.push(a.playbackRate);
    out.push(/turn/.test(document.querySelector('#dock').innerText));`), [20, 32, 32, 20, 0, 20, 0, 1.25, 1.5, 1.25, 1, 0.75, 0.75, true]);
  assert.deepEqual(await inPage(dir, `${setup}out.push(a.playbackRate,document.querySelector('#pb-speed').textContent);`), [0.75, '0.75x'], 'the speed is remembered');
  assert.deepEqual(await inPage(dir, `${setup}let seen='';Element.prototype.scrollIntoView=function(){seen=this.textContent;};a.currentTime=0;key(']');out.push(seen.includes('00:20'));
    const rules=[...document.styleSheets].flatMap(s=>[...s.cssRules]).filter(r=>r.media?.mediaText==='print').map(r=>r.cssText).join();out.push(/#dock/.test(rules));`), [true, true]);
  // Speech at 0-20, 20-32 and 32-50 of 60 s: nothing to skip. The second page has a pause from 5 to 40.
  await makePlayer(dir, { id, title: 'Call', createdAt: '2026-12-08T17:09:34.915Z', inputs: { remote: 'remote.wav' } },
    [[0, 5], [40, 50]].map(([start, end]) => ({ start, end, text: 'Hello team.', speaker: 'Speaker 1', track: 'remote', speakerId: 'remote-01' })));
  assert.deepEqual(await inPage(dir, `${setup}
    let paused=false;Object.defineProperty(a,'paused',{get:()=>paused});
    const tick=t=>{time=t;a.dispatchEvent(new Event('timeupdate'));out.push(Math.round(time*10)/10);};
    tick(10);key('s');out.push(document.querySelector('#pb-skip').getAttribute('aria-pressed'));
    tick(3);tick(5.2);tick(10);tick(39.7);tick(52);paused=true;tick(10);
    while(a.playbackRate!==2)key('>');time=20;key('<');out.push(document.querySelector('#pb-dur').textContent);`),
  [10, 'true', 3, 5.2, 39.7, 39.7, 52, 10, '01:00 · 00:26 left']);
  assert.deepEqual(await inPage(dir, `${setup}
    const s=document.querySelector('#pb-speed'),q=document.querySelector('#query');
    while(a.playbackRate!==1)key('<');s.dispatchEvent(new MouseEvent('click',{shiftKey:true,bubbles:true}));out.push(a.playbackRate);s.click();out.push(a.playbackRate);
    out.push(document.querySelector('#pb-skip').textContent);
    let seen=0;Element.prototype.scrollIntoView=()=>{seen++;};
    q.value='zebra';q.oninput();out.push(document.querySelectorAll('article:not([hidden])').length);q.value='hello';q.oninput();q.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    out.push(q.value,document.querySelectorAll('article:not([hidden])').length,seen);`), [0.75, 1, 'Skip pauses · 1 min', 0, '', 2, 1]);
  await makePlayer(dir, { id, title: 'Call', createdAt: '2026-12-08T17:09:34.915Z', inputs: { remote: 'remote.wav' } },
    [[0, 5, 'Red apple.'], [20, 25, 'Green pear.'], [40, 50, 'Green apple.']].map(([start, end, text]) => ({ start, end, text, speaker: 'Speaker 1', track: 'remote', speakerId: 'remote-01' })));
  assert.deepEqual(await inPage(dir, `${setup}
    for(const k of ['5','0','9'])key(k),out.push(at());out.push(key('5',document.querySelector('#query')),at());
    const q=document.querySelector('#query');out.push(key('/'),document.activeElement===q,key('/',q));
    q.value='apple';q.oninput();const hit=()=>document.querySelector('article.found')?.id;
    for(const k of ['ArrowDown','ArrowDown','ArrowDown','ArrowUp','ArrowUp'])key(k,q),out.push(hit());
    key('ArrowDown',q);key('Enter',q);await new Promise(r=>setTimeout(r,50));out.push(at(),calls.length);
    q.value='';q.oninput();out.push(hit()??null,key('Enter',q));`),
  [30, 0, 54, false, 54, true, true, false, 'turn-1', 'turn-3', 'turn-3', 'turn-1', 'turn-1', 40, 1, null, false]);
  assert.deepEqual(await inPage(dir, `${setup}
    let text='';Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{text=t;}}});
    const b=document.querySelector('#turn-2 .edit');b.click();await new Promise(r=>setTimeout(r,50));out.push(text,b.textContent);
    let paused=true;Object.defineProperty(a,'paused',{get:()=>paused});
    out.push(document.title);paused=false;a.onplay();out.push(document.title);paused=true;a.onpause();out.push(document.title);`),
  ['[00:20] Speaker 1: Green pear.', 'Copied', 'Call | Crisp Local', '▶ Call | Crisp Local', 'Call | Crisp Local']);
  assert.deepEqual(await inPage(dir, `${setup}
    const q=document.querySelector('#query'),box=document.querySelector('#keys'),names=()=>[...document.querySelectorAll('#speaker option')].map(o=>o.textContent).join();
    out.push(names());q.value='apple';q.oninput();out.push(names());key('ArrowDown',q);out.push(document.querySelector('#matches').textContent);q.value='';q.oninput();out.push(names());
    time=0;key('?');out.push(box.open,key('l'),at());box.close();out.push(key('l'),at(),key('?',q),box.open);`),
  ['All speakers,Speaker 1', 'All speakers,Speaker 1 (2)', 'Turn 1 of 2, Speaker 1 at 00:00. Enter plays it.', 'All speakers,Speaker 1', true, false, 0, true, 15, false, false]);
  // G finds the turn at this moment. Turns without a hit are dim in the lanes. Copy says which text it took.
  await makePlayer(dir, { id, title: 'Call', createdAt: '2026-12-08T17:09:34.915Z', cleanupModel: 'm', inputs: { remote: 'remote.wav' } },
    [[0, 5, 'Red apple.'], [20, 25, 'um pear.'], [40, 50, 'Green apple.']].map(([start, end, text]) => ({ start, end, text, ...(text === 'um pear.' && { cleanText: 'Pear.' }), speaker: 'Speaker 1', track: 'remote', speakerId: 'remote-01' })));
  assert.deepEqual(await inPage(dir, `${setup}
    const q=document.querySelector('#query'),on=()=>document.activeElement.id,dim=()=>[...document.querySelectorAll('.mark')].map(m=>+m.classList.contains('dim')).join('');
    for(const t of [2,10,22,45])time=t,key('g'),out.push(on());out.push(dim());
    q.value='apple';q.oninput();out.push(dim());time=22;key('g');out.push(on(),q.value,dim());
    let text='';Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{text=t;}}});const said=()=>document.querySelector('#copy-status').textContent;
    const copy=async()=>{document.querySelector('#turn-2 .edit').click();await new Promise(r=>setTimeout(r,20));out.push(text,said());};
    await copy();document.querySelector('#view-original').click();await copy();`),
  ['turn-1', 'turn-1', 'turn-2', 'turn-3', '000', '010', 'turn-2', '', '000', '[00:20] Speaker 1: Pear.', 'Copied one turn, cleaned text.', '[00:20] Speaker 1: um pear.', 'Copied one turn, original text.']);
  assert.deepEqual(await inPage(dir, `${setup}
    let text='';Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{text=t;}}});
    const q=document.querySelector('#query'),b=document.querySelector('#copy-shown'),say=()=>document.querySelector('#say').textContent;out.push(b.hidden);
    q.value='apple';q.oninput();out.push(b.hidden);b.click();await new Promise(r=>setTimeout(r,20));out.push(text,document.querySelector('#copy-status').textContent);
    q.value='zebra';q.oninput();out.push(b.hidden);q.value='';q.oninput();key('>');out.push(say());key('5');out.push(say());
    // Follow: only while the turn that played before is on the screen.
    let paused=false,moved=[];Object.defineProperty(a,'paused',{get:()=>paused});Element.prototype.scrollIntoView=function(){moved.push(this.id);};
    const box={'turn-1':[100,200],'turn-2':[5000,5100],'turn-3':[9000,9100]};
    for(const r of document.querySelectorAll('article'))r.getBoundingClientRect=()=>({top:box[r.id][0],bottom:box[r.id][1],height:100});
    const tick=t=>{time=t;a.dispatchEvent(new Event('timeupdate'));};
    tick(1);tick(10);out.push(moved.join());tick(21);out.push(moved.join());tick(41);out.push(moved.join());
    box['turn-3']=[100,200];tick(42);paused=true;tick(1);out.push(moved.join());
    // A button goes back to the sound after you scroll away, and buttons go through the hits.
    const go=document.querySelector('#to-now'),steps=document.querySelector('#hit-steps');out.push(go.hidden);paused=false;tick(42);out.push(go.hidden);
    box['turn-3']=[9000,9100];dispatchEvent(new Event('scroll'));out.push(go.hidden,go.textContent);moved=[];go.click();out.push(moved.join());
    box['turn-3']=[100,200];tick(43);out.push(go.hidden,steps.hidden);
    q.value='apple';q.oninput();out.push(steps.hidden);moved=[];for(const b of ['next','next','next','prev'])document.querySelector('#hit-'+b).click();out.push(moved.join());
    q.value='pear';q.oninput();out.push(steps.hidden);`),
  [true, false, '[00:00] Speaker 1: Red apple.\n[00:40] Speaker 1: Green apple.', 'Copied 2 turns, cleaned text.', true, 'Speed 1.25', 'At 00:30', '', 'turn-2', 'turn-2', 'turn-2',
    true, true, false, 'Playing turn ↓', 'turn-3', true, true, false, 'turn-1,turn-3,turn-3,turn-1', true]);
  writeWav(path.join(dir, 'me.wav'), new Float32Array(48000 * 60), 48000);
  await makePlayer(dir, { id, title: 'Call', createdAt: '2026-12-08T17:09:34.915Z', inputs: { remote: 'remote.wav', me: 'me.wav' } },
    [[0, 5, 'remote'], [2, 50, 'me'], [50, 55, 'remote']].map(([start, end, track]) => ({ start, end, text: 'Hello team.', speaker: 'Speaker 1', track, speakerId: track + '-01' })));
  assert.deepEqual(await inPage(dir, `const s=()=>document.querySelector('#pb-skip').textContent;out.push(s());
    document.querySelectorAll('audio').forEach(a=>{if(a.src.includes('me.wav'))a.onplay();});out.push(s());
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'g',bubbles:true}));out.push(document.activeElement.id);`), ['Skip pauses · 1 min', 'Skip pauses', 'turn-2'], 'the saved time belongs to the track that plays');
  await makePlayer(dir, { id, title: 'Call', createdAt: '2026-12-08T17:09:34.915Z', inputs: { remote: 'remote.wav' } },
    [{ start: 0, end: 5, text: 'Hello team.', speaker: 'Speaker 1', track: 'remote', speakerId: 'remote-01' }]);
  await fs.rm(path.join(dir, 'remote.wav'));
  assert.deepEqual(await inPage(dir, `await new Promise(r=>setTimeout(r,500));const n=document.querySelector('#notice');out.push(n.hidden,/remote\\.wav is not beside/.test(n.textContent));`), [false, true], 'a missing sound file is named');
});
