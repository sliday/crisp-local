import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable, PassThrough } from 'node:stream';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes, createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crisp-bridge-'));
process.env.CRISP_HOME = path.join(tmp, "private space's home");
after(() => fs.rm(tmp, { recursive: true, force: true }));
const { connectReceiver, serveNative, encode, hostName } = await import('../lib/native-bridge.mjs');
const { install, originFor } = await import('../lib/install-bridge.mjs');
const { listen } = await import('../lib/host.mjs');
const { init } = await import('../lib/store.mjs');
const token = randomBytes(32).toString('hex');
const origin = `chrome-extension://${'a'.repeat(32)}/`;
const req = encode({ op: 'connect' });
function decode(b) {
  const n = os.endianness() === 'LE' ? b.readUInt32LE() : b.readUInt32BE();
  assert.equal(n + 4, b.length); return JSON.parse(b.subarray(4));
}
async function run(chunks, argv = origin, connect = async () => token) {
  const out = [];
  await serveNative({ expected: origin, origin: argv, input: Readable.from(chunks),
    output: new Writable({ write(chunk, _, done) { out.push(decode(chunk)); done(); } }), connect });
  return out;
}
test('native framing handles fragmented headers/bodies and multiple messages per chunk', async () => {
  const chunks = [...req].map(x => Buffer.of(x)); chunks.push(Buffer.concat([req, req]));
  assert.deepEqual(await run(chunks), Array(3).fill({ token }));
});
test('complete request replies while stdin stays open', async () => {
  const input = new PassThrough(); const out = new PassThrough();
  const result = new Promise(ok => out.once('data', ok));
  const running = serveNative({ expected: origin, origin, input, output: out, connect: async () => token });
  input.write(req); assert.deepEqual(decode(await result), { token }); input.end(); await running;
});
test('malformed length/JSON/UTF8, incomplete frames, unsupported payload and wrong argv fail before connect', async () => {
  let calls = 0; const c = async () => { calls++; return token; };
  for (const data of [Buffer.of(0xff, 0xff, 0xff, 0xff), Buffer.alloc(4), req.subarray(0, 3), req.subarray(0, -1),
    Buffer.concat([req.subarray(0, 4), Buffer.alloc(req.length - 4, 255)]), encode('bad'), encode({ op: 'connect', extra: 1 }),
    Buffer.concat([req.subarray(0, 4), Buffer.alloc(req.length - 4, 65)])]) {
    assert.equal(typeof (await run([data], origin, c))[0].error, 'string');
  }
  for (const wrong of [origin.slice(0, -1), origin + 'x', 'chrome-extension://' + 'b'.repeat(32) + '/']) {
    assert.equal(typeof (await run([req], wrong, c))[0].error, 'string');
  }
  assert.equal(calls, 0); assert.deepEqual(await run([]), []);
  assert.deepEqual(await run([req], origin, async () => { throw Error(token); }), [{ error: 'Could not verify the local receiver.' }]);
});
async function mock(t, handler) {
  const s = http.createServer(handler); await new Promise((ok, no) => s.once('error', no).listen(0, '127.0.0.1', ok));
  t.after(() => new Promise(ok => { s.close(ok); s.closeAllConnections(); })); return s.address().port;
}
const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
test('real loopback receiver, existing token and authenticated nonexistent session; no restart', async t => {
  const expected = await init(); const s = await listen({ port: 0 }); t.after(() => new Promise(ok => s.close(ok)));
  let starts = 0; const result = await connectReceiver({ port: s.address().port, launch: () => { starts++; } });
  assert.ok(result === expected); assert.equal(starts, 0);
  assert.deepEqual(await fs.readdir(path.join(process.env.CRISP_HOME, 'sessions')), []);
});
test('refused port starts helper once, then verifies it', async t => {
  const temp = http.createServer(); await new Promise(ok => temp.listen(0, '127.0.0.1', ok));
  const { port } = temp.address(); await new Promise(ok => temp.close(ok));
  let starts = 0;
  const result = await connectReceiver({ port, launch: async () => { starts++; const s = await listen({ port }); t.after(() => new Promise(ok => s.close(ok))); } });
  assert.ok(result === await init()); assert.equal(starts, 1);
});
test('legacy receiver, wrong HMAC, redirects, stale proof, and a dropped proved socket never receive credentials or trigger replacement', async t => {
  for (const mode of ['legacy', 'unrelated', 'redirect', 'stale', 'drop']) {
    let exposed = false, starts = 0, redirect = false;
    const port = await mock(t, (req, res) => {
      if (req.headers.authorization) exposed = true;
      if (req.url === '/health') return json(res, 200, { ok: mode !== 'unrelated', version: 1 });
      if (req.url !== '/bridge-proof') { redirect = true; return json(res, 404, {}); }
      if (mode === 'legacy') return json(res, 401, { error: 'Pair the extension first' });
      if (mode === 'redirect') { res.setHeader('Location', '/elsewhere'); return json(res, 302, {}); }
      const nonce = mode === 'stale' ? '0'.repeat(64) : req.headers['x-crisp-challenge'];
      const proof = createHmac('sha256', token).update(`${hostName}:v1:${nonce}`).digest('hex');
      if (mode === 'drop') res.setHeader('Connection', 'close');
      json(res, 200, { proof });
    });
    await assert.rejects(() => connectReceiver({ port, load: async () => token, launch: () => { starts++; } }), mode === 'legacy' ? /upgrade/i : undefined);
    assert.equal(exposed, false); assert.equal(redirect, false); assert.equal(starts, 0);
  }
});
test('post-proof authenticated read requires 404 (not 401, a live session, or another 2xx)', async t => {
  for (const status of [200, 201, 401, 404]) {
    let probePath, sentAuth = false;
    const port = await mock(t, (req, res) => {
      if (req.url === '/health') return json(res, 200, { ok: true, version: 2 });
      if (req.url === '/bridge-proof') return json(res, 200, { proof: createHmac('sha256', token).update(`${hostName}:v1:${req.headers['x-crisp-challenge']}`).digest('hex') });
      probePath = req.url; sentAuth = req.headers.authorization === `Bearer ${token}`; return json(res, status, { error: 'missing' });
    });
    const pending = connectReceiver({ port, load: async () => token });
    if (status === 404) assert.ok(await pending === token); else await assert.rejects(pending);
    assert.equal(probePath, '/sessions/00000000-0000-4000-8000-000000000000'); assert.equal(sentAuth, true);
  }
});
test('installer pins path-derived origin, handles spaces/quotes, and reruns without altering other hosts', async () => {
  const support = path.join(tmp, 'fake browser roots'); const extension = path.join(tmp, "unpacked recorder's folder");
  await fs.mkdir(extension); await fs.writeFile(path.join(extension, 'manifest.json'), '{"manifest_version":3}');
  const origin = await install({ extension, support }); assert.match(origin, /^chrome-extension:\/\/[a-p]{32}\/$/);
  assert.equal(originFor('/tmp/crisp-local/extension'), originFor('/tmp/crisp-local/extension'));
  assert.match(originFor('/tmp/crisp-local/extension'), /^chrome-extension:\/\/[a-p]{32}\/$/);
  const other = path.join(support, 'Aside/NativeMessagingHosts/other.json'); await fs.writeFile(other, '{}');
  assert.equal(await install({ extension, support }), origin); assert.equal(await fs.readFile(other, 'utf8'), '{}');
  for (const browser of ['Aside', 'Google/Chrome']) {
    const file = path.join(support, browser, 'NativeMessagingHosts', `${hostName}.json`);
    const m = JSON.parse(await fs.readFile(file)); assert.equal(m.name, hostName); assert.equal(m.type, 'stdio'); assert.deepEqual(m.allowed_origins, [origin]);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600); assert.equal((await fs.stat(m.path)).mode & 0o777, 0o700);
    const result = spawnSync(m.path, ['chrome-extension://denied/'], { input: req, env: { ...process.env, PATH: '/usr/bin:/bin' } });
    assert.equal(result.status, 0); assert.equal(result.stderr.length, 0); assert.deepEqual(decode(result.stdout), { error: 'Extension origin denied.' });
  }
});
