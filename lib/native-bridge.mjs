import http from 'node:http';
import path from 'node:path';
import { promises as fs, constants as F } from 'node:fs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { endianness } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import {library, showLocal, deleteLocal, searchLibrary, openTurn} from './library.mjs';
import { home, list, dir, save } from './store.mjs';
import { readSettings, writeSettings } from './settings.mjs';
import { discoverLocalModels } from './models.mjs';
import { authorizeInbound } from './inbound-authority.mjs';

export const hostName = 'app.crisp_local.bridge';
const root = fileURLToPath(new URL('../', import.meta.url));
const probe = '/sessions/00000000-0000-4000-8000-000000000000';
const upgrade = 'Receiver does not support secure pairing. Upgrade and restart it when idle.';
const rejected = 'Could not verify the local receiver.';
class PublicError extends Error {}

const little = endianness() === 'LE';
const limit = 4096; // A connect message is only 16 bytes, not a bulk-data channel.
export function encode(value) {
  const body = Buffer.from(JSON.stringify(value));
  const head = Buffer.alloc(4);
  if (little) head.writeUInt32LE(body.length); else head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

// Yield complete requests as soon as they arrive. Chrome does not close stdin
// while waiting for the reply. A chunk can split any header/body or hold several.
async function* requests(input) {
  const head = Buffer.alloc(4);
  let body = null, offset = 0;
  for await (const chunk of input) {
    for (let i = 0; i < chunk.length;) {
      const target = body ?? head;
      const n = Math.min(target.length - offset, chunk.length - i);
      chunk.copy(target, offset, i, i + n); i += n; offset += n;
      if (offset !== target.length) continue;
      offset = 0;
      if (!body) {
        const length = little ? head.readUInt32LE() : head.readUInt32BE();
        if (!length || length > limit) throw Error();
        body = Buffer.alloc(length);
      } else {
        yield JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
        body = null;
      }
    }
  }
  if (offset || body) throw Error();
}

export async function serveNative({ expected, origin, input, output, connect = connectReceiver }) {
  const send = value => new Promise((ok, no) => output.write(encode(value), e => e ? no(e) : ok()));
  if (!/^chrome-extension:\/\/[a-p]{32}\/$/.test(expected) || origin !== expected) {
    await send({ error: 'Extension origin denied.' }); return;
  }
  try {
    for await (const req of requests(input)) {
      if (req?.op === 'authorize-inbound') {
        let reply;
        try { reply = { ok: true, ...(await authorizeInbound(req)) }; }
        catch { reply = { error: 'Could not authorize inbound audio.' }; }
        await send(reply); continue;
      }
      if(req?.op==='library' && Object.keys(req).length===1){try{const [items,settings,models]=await Promise.all([library(),readSettings(),discoverLocalModels()]);await send({items,autoIngest:settings.autoIngest,settings,models});}catch{await send({error:'Recordings folder unavailable.'});}continue;}
      if (req?.op === 'set-settings' && Object.keys(req).length >= 2 && Object.keys(req).length <= 7) {
        const { op: _op, ...patch } = req;
        let reply;
        try { reply = { ok: true, ...(await writeSettings(patch)) }; }
        catch { reply = { error: 'Unsupported native request.' }; }
        await send(reply); continue;
      }
      if (req?.op === 'ingest-reviewed' && Object.keys(req).length === 1) {
        let reply;
        try { reply = await ingestReviewedSessions(); }
        catch { reply = { error: 'Private gbrain ingest unavailable.' }; }
        await send(reply); continue;
      }
      if (req?.op === 'search' && Object.keys(req).length === 2 && Object.hasOwn(req,'query')) {
        let reply;
        try { reply = await searchLibrary(req.query); }
        catch { reply = { error:'Local recording search unavailable.' }; }
        await send(reply); continue;
      }
      if (req?.op === 'open-turn' && Object.keys(req).length === 3 && Object.hasOwn(req,'id') && Object.hasOwn(req,'index')) {
        let reply;
        try { reply = await openTurn(req.id,req.index); }
        catch { reply = { error:'This transcript turn is not ready to open.' }; }
        await send(reply); continue;
      }
      if(req?.op==='open-item' && Object.keys(req).length===3){try{await send(await showLocal(req.id,req.kind));}catch{await send({error:'This local recording is not ready to open.'});}continue;}
      if(req?.op==='delete-item' && Object.keys(req).length===2 && Object.hasOwn(req,'id')){try{await send(await deleteLocal(req.id));}catch{await send({error:'This local recording cannot be deleted right now.'});}continue;}
      if (!req || req.op !== 'connect' || Object.keys(req).length !== 1) {
        await send({ error: 'Unsupported native request.' }); continue;
      }
      let reply;
      try { reply = { token: await connect() }; }
      catch (e) { reply = { error: e instanceof PublicError ? e.message : rejected }; }
      await send(reply);
    }
  } catch { await send({ error: 'Invalid native frame.' }); }
}

async function ingestReviewedSessions() {
  const items = (await list()).filter(
    m => m.state === 'reviewed' || (m.state === 'needs_attention' && m.phase === 'ingest')
  );
  let ingested = 0, failed = 0;
  for (const m of items) {
    const ok = await new Promise(resolve => {
      const child = spawn(process.execPath, [path.join(root, 'review/ingest'), dir(m.id)], {
        cwd: root,
        stdio: 'ignore',
      });
      child.once('error', () => resolve(false));
      child.once('close', code => resolve(code === 0));
    });
    if (ok) {
      await save({ ...m, state: 'ingested', error: null });
      ingested++;
    } else {
      failed++;
    }
  }
  return { ok: true, ingested, failed };
}

async function readToken() {
  const f = await fs.open(path.join(home, 'token'), F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const st = await f.stat();
    if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o077) || st.size > 66) throw Error();
    const token = (await f.readFile('utf8')).trim();
    if (!/^[0-9a-f]{64}$/.test(token)) throw Error();
    return token;
  } finally { await f.close(); }
}

// Use exactly one TCP connection for all verification steps. If the receiver
// closes after proof, never reconnect with a bearer that was verified elsewhere.
function singleConnection() {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  let used = false;
  const create = agent.createConnection.bind(agent);
  agent.createConnection = (options, cb) => {
    if (used) { cb(Error('Connection changed')); return; }
    used = true; return create(options, cb);
  };
  return agent;
}

async function get(agent, port, resource, headers = {}) {
  const deadline = AbortSignal.timeout(2000);
  return new Promise((ok, no) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: resource, agent, headers, signal: deadline, maxHeaderSize: 8192 }, res => {
      let bytes = 0; const chunks = [];
      res.on('error', no);
      res.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 4096) req.destroy(Error('Oversize response')); else chunks.push(chunk);
      });
      res.on('end', () => {
        try { ok({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch { no(Error('Unexpected response')); }
      });
    });
    req.on('error', no);
  });
}

async function verify(port, load) {
  const agent = singleConnection();
  try {
    // Only the initial connection refusal is evidence the port is offline.
    const h = await get(agent, port, '/health');
    if (h.status !== 200 || h.data?.ok !== true || ![1, 2].includes(h.data.version)) throw Error();
    const challenge = randomBytes(32).toString('hex');
    const p = await get(agent, port, '/bridge-proof', { 'x-crisp-challenge': challenge });
    if (p.status === 401 || p.status === 404) throw new PublicError(upgrade);
    if (p.status !== 200 || !/^[0-9a-f]{64}$/.test(p.data?.proof)) throw Error();
    const token = await load();
    const expected = createHmac('sha256', token).update(`${hostName}:v1:${challenge}`).digest();
    if (!timingSafeEqual(expected, Buffer.from(p.data.proof, 'hex'))) throw Error();
    // No recording created or listed. An unpaired token yields 401, not 404.
    const auth = await get(agent, port, probe, { Authorization: `Bearer ${token}` });
    if (auth.status !== 404 || typeof auth.data?.error !== 'string') throw Error();
    return token;
  } finally { agent.destroy(); }
}

function start() {
  return new Promise((ok, no) => {
    const child = spawn(path.join(root, 'bin/crisp'), ['serve'], { cwd: root, detached: true,
      stdio: 'ignore', env: { ...process.env, CRISP_NODE: process.execPath } });
    child.once('error', no); child.once('spawn', () => { child.unref(); ok(); });
  });
}

export async function connectReceiver({ port = 47832, load = readToken, launch = start, attempts = 40 } = {}) {
  try { return await verify(port, load); }
  catch (e) { if (e.code !== 'ECONNREFUSED') throw e; }
  await launch();
  for (let n = 0; n < attempts; n++) {
    await delay(100);
    try { return await verify(port, load); }
    catch (e) { if (e.code !== 'ECONNREFUSED') throw e; }
  }
  throw new PublicError('Local receiver did not start.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.umask(0o077);
  process.stdout.on('error', () => process.exit(1)); // Browser disconnected.
  try { await serveNative({ expected: process.argv[2], origin: process.argv[3], input: process.stdin, output: process.stdout }); }
  catch { process.exitCode = 1; }
  finally { process.stdin.destroy(); }
}
