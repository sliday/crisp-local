import { promises as fs, constants as F } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { uuid, sessions } from './store.mjs';

const open = promisify(execFile);
const RECENT = 40, MAX_HITS = 40, MAX_QUERY = 160, SNIPPET = 192, MAX_TURNS = 12000;
const MAX_ENTRIES = 2048, META_BYTES = 192 * 1024, PLAYER_BYTES = 4 * 1024 * 1024;
const validId = id => typeof id === 'string' && id.length === 36 && uuid.test(id);
const unavailable = () => Error('Unavailable');

// Library captions are independent of source titles, which are hashed in review handoffs.
function libraryTitle(x) {
  if (typeof x.libraryTitle === 'string' && x.libraryTitle.trim()) return x.libraryTitle.trim().slice(0,160);
  if (x.source === 'meet' && x.state === 'needs_attention' && x.phase === 'transcription' && x.error === 'ASR returned no speech; original audio retained') return 'No speech detected';
  return (typeof x.title === 'string' && x.title || 'Untitled call').slice(0,160);
}

async function sessionRoot() {
  if (!(await fs.lstat(sessions)).isDirectory()) throw unavailable();
  return fs.realpath(sessions); // e.g. /var -> /private/var on macOS
}
async function folderFor(root, id) {
  if (!validId(id)) throw unavailable();
  const folder = path.join(root, id);
  if (!(await fs.lstat(folder)).isDirectory() || await fs.realpath(folder) !== folder) throw unavailable();
  return folder;
}
// Never stream through a symlink, device, FIFO or growing/unbounded JSON file.
async function readLocal(file, max, budget) {
  const h = await fs.open(file, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const s = await h.stat();
    if (!s.isFile() || s.nlink !== 1 || await fs.realpath(file) !== file) throw unavailable();
    if (s.size > max || s.size > budget.left) { budget.limited = true; throw unavailable(); }
    budget.left -= s.size;
    const data = Buffer.alloc(s.size);
    for (let pos = 0; pos < data.length;) {
      const { bytesRead } = await h.read(data, pos, data.length - pos, pos);
      if (!bytesRead) throw unavailable();
      pos += bytesRead;
    }
    return data.toString('utf8');
  } finally { await h.close(); }
}
async function recent() {
  let root;
  try { root = await sessionRoot(); } catch (e) { if (e.code === 'ENOENT') return {rows:[],limited:false}; throw e; }
  const rows = [], budget = {left:8*1024*1024, limited:false};
  const listing = await fs.opendir(root);
  let entries = 0;
  for await (const entry of listing) {
    if (++entries > MAX_ENTRIES) { budget.limited = true; break; }
    const id = entry.name;
    if (!entry.isDirectory() || !validId(id)) continue;
    try {
      const folder = await folderFor(root, id);
      const m = JSON.parse(await readLocal(path.join(folder,'session.json'), META_BYTES, budget));
      if (m?.id !== id || typeof m.createdAt !== 'string' || m.createdAt.length > 40 || !Number.isFinite(Date.parse(m.createdAt))) continue;
      rows.push({id,title:libraryTitle(m),at:m.createdAt,imported:m.source!=='meet',state:typeof m.state === 'string' ? m.state.slice(0,64) : '',partial:m.partial===true});
    } catch { /* An incomplete session cannot suppress other recordings. */ }
  }
  rows.sort((a,b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
  return {root, rows:rows.slice(0,RECENT), limited:budget.limited || rows.length > RECENT};
}
async function hasReview(root,id) {
  try { return (await fs.lstat(path.join(await folderFor(root,id),'player.html'))).isFile(); }
  catch { return false; }
}
export async function library() {
  const {root,rows} = await recent();
  return Promise.all(rows.map(async x => ({...x,review:await hasReview(root,x.id)})));
}

// writePlayer serializes compact, '<'-escaped JSON as the argument of a single
// inline render function. Parse data, never evaluate code or rebuild turn order
// from ASR/Markdown, which can differ from the displayed review.
async function reviewData(root,id,budget) {
  const file = path.join(await folderFor(root,id),'player.html');
  const html = await readLocal(file,PLAYER_BYTES,budget);
  const head = /<script nonce="[0-9a-f]{32}">\(function render\(d\)\{/.exec(html);
  const tail = ');</script></html>';
  if (!head || !html.endsWith(tail)) throw unavailable();
  const split = html.indexOf('})({',head.index+head[0].length);
  if (split < 0) throw unavailable();
  const body = html.slice(split+3,-tail.length);
  if (body.includes('<')) throw unavailable();
  const data = JSON.parse(body);
  if (data?.id !== id || !Array.isArray(data.segments) || !data.plan || !data.inputs) throw unavailable();
  const anchors = html.slice(head.index,split).includes("r.id='turn-'+(i+1)");
  if (data.segments.length > MAX_TURNS) { budget.limited = true; throw unavailable(); }
  if (!data.segments.every(validTurn)) throw unavailable();
  return {file,segments:data.segments,anchors};
}
const validTurn = s => s && typeof s.text === 'string' && Number.isFinite(s.start) && s.start >= 0 && Number.isFinite(s.end) && s.end >= s.start && s.end <= 8.64e12;
function snippet(text,at,len) {
  const before = Math.min(32,SNIPPET-2-len);
  const from = Math.max(0,Math.min(at-before,text.length-SNIPPET+2));
  const part = text.slice(from, from+SNIPPET-2).replace(/\s+/gu,' ').trim();
  return (from ? '…' : '') + part + (from+SNIPPET-2 < text.length ? '…' : '');
}
export async function searchLibrary(query) {
  if (typeof query !== 'string' || query.length > MAX_QUERY) throw Error('Invalid search');
  query = query.trim();
  if (!query) return {hits:[],limited:false};
  const match = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'iu'); // literal, not a user regexp
  const {root,rows,limited} = await recent();
  const titles = [], turns = [], budget = {left:24*1024*1024,limited};
  for (const {id,title,at} of rows) {
    const titleMatch = match.test(title);
    if (!titleMatch && titles.length+turns.length > MAX_HITS) continue;
    let review = false;
    try {
      const data = await reviewData(root,id,budget);
      review = true;
      if (data.anchors) for (let index=0; index<data.segments.length; index++) {
        if (titles.length+turns.length > MAX_HITS) break;
        const s = data.segments[index];
        const m = match.exec(s.text);
        if (m) turns.push({id,title,at,index,snippet:snippet(s.text,m.index,m[0].length),start:s.start,review:true});
      }
    } catch { /* Missing, oversized, legacy or damaged reviews still have a searchable title. */ }
    if (titleMatch) titles.push({id,title,at,index:null,snippet:title,start:null,review});
  }
  const hits = [...titles,...turns];
  return {hits:hits.slice(0,MAX_HITS),limited:budget.limited || hits.length>MAX_HITS};
}

export async function openTurn(id,index) {
  if (!validId(id) || !Number.isSafeInteger(index) || index<0 || index>=MAX_TURNS) throw Error('Invalid turn');
  const root = await sessionRoot(), folder = await folderFor(root,id);
  const metadata = JSON.parse(await readLocal(path.join(folder,'session.json'),META_BYTES,{left:META_BYTES}));
  if (metadata?.id !== id) throw unavailable();
  const {file,segments,anchors} = await reviewData(root,id,{left:PLAYER_BYTES});
  if (!anchors || index>=segments.length) throw unavailable();
  const url = pathToFileURL(file);
  url.hash = `turn-${index+1}`;
  // Only the origin-checked extension receives this URL, and only on an explicit
  // open-turn. Open in its own browser so LaunchServices cannot drop the anchor.
  return {ok:true,url:url.href};
}
export async function showLocal(id,kind,launch=open) {
  if (!validId(id) || !['folder','review'].includes(kind)) throw Error('Invalid item');
  const folder = await folderFor(await sessionRoot(),id);
  const file = kind==='review' ? path.join(folder,'player.html') : folder;
  if (kind==='review' && (!(await fs.lstat(file)).isFile() || await fs.realpath(file)!==file)) throw unavailable();
  await launch('/usr/bin/open',[file]);
  return {ok:true};
}
export async function deleteLocal(id) {
  if (!validId(id)) throw Error('Invalid item');
  const root = await sessionRoot();
  const folder = await folderFor(root,id);
  if (path.dirname(folder) !== root) throw unavailable();
  let state = '';
  try {
    const m = JSON.parse(await readLocal(path.join(folder,'session.json'),META_BYTES,{left:META_BYTES}));
    if (m?.id !== id) throw unavailable();
    state = typeof m.state === 'string' ? m.state : '';
  } catch (e) {
    if (e?.code !== 'ENOENT') throw unavailable();
  }
  if (state === 'recording' || state === 'processing') throw Error('Cannot delete active recording');
  await fs.rm(folder,{recursive:true,force:false});
  return {ok:true,id};
}
