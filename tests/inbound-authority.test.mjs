import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { randomUUID, webcrypto } from 'node:crypto';
import { Readable, Writable } from 'node:stream';

// Import only after pinning CRISP_HOME. No test touches a real profile or signer.
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crisp-inbound-'));
after(() => fs.rm(tmp, { recursive: true, force: true }));
const home = process.env.CRISP_HOME = path.join(tmp, 'data');
const extension = path.join(tmp, 'unpacked');
const support = path.join(tmp, 'fake browser');
await fs.mkdir(extension);
const manifest = '{"manifest_version":3,"permissions":[]}';
await fs.writeFile(path.join(extension, 'manifest.json'), manifest);
const { install, originFor } = await import('../lib/install-bridge.mjs');
const { serveNative, encode } = await import('../lib/native-bridge.mjs');
const { authorizeInbound, provisionAuthorityScript } = await import('../lib/inbound-authority.mjs');
const script = path.join(extension, 'meet-authority.js');
const file = path.join(home, 'meet-inbound-signing-v1.pk8');
const origin = originFor(await fs.realpath(extension));
const req = { op: 'authorize-inbound', room: 'abc-defg-hij', key: randomUUID() };
async function request(obj, caller = origin) {
  const out = [];
  await serveNative({ expected: origin, origin: caller, input: Readable.from([encode(obj)]),
    output: new Writable({ write(chunk, _, cb) { out.push(JSON.parse(chunk.subarray(4))); cb(); } }) });
  assert.equal(out.length, 1); return out[0];
}
function extractPublic(source) {
  const context = vm.createContext({}); vm.runInContext(source, context);
  assert.ok(vm.runInContext(`Object.isFrozen(__crispMeetAuthorityV1) &&
    Object.getOwnPropertyDescriptor(globalThis,'__crispMeetAuthorityV1').writable === false &&
    Object.getOwnPropertyDescriptor(globalThis,'__crispMeetAuthorityV1').configurable === false`, context));
  const jwk = { ...context.__crispMeetAuthorityV1 };
  assert.deepEqual(Object.keys(jwk).sort(), ['crv','kty','x','y']);
  assert.equal(jwk.crv, 'P-256'); assert.equal(jwk.kty, 'EC');
  return jwk;
}
const denied = { error: 'Could not authorize inbound audio.' };

test('unauthorized and uninstalled requests cannot create a signer; bootstrap is atomic and stable', async () => {
  assert.deepEqual(await request(req, origin + 'x'), { error: 'Extension origin denied.' });
  assert.deepEqual(await request(req), denied);
  await assert.rejects(fs.stat(home), { code: 'ENOENT' });
  const installers = await Promise.all(Array.from({ length: 10 }, () => provisionAuthorityScript(extension)));
  assert.equal(new Set(installers).size, 1); assert.deepEqual(await fs.readdir(home), [path.basename(file)]);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal(await install({ extension, support }), origin);
  assert.equal(await fs.readFile(script, 'utf8'), installers[0]);
  const first = extractPublic(installers[0]);
  await install({ extension, support });
  assert.deepEqual(extractPublic(await fs.readFile(script, 'utf8')), first);
  assert.equal(await fs.readFile(path.join(extension, 'manifest.json'), 'utf8'), manifest);
  assert.deepEqual((await fs.readdir(extension)).sort(), ['manifest.json','meet-authority.js']);
});

test('independent installations do not share signing material', async () => {
  const first = extractPublic(await provisionAuthorityScript(extension));
  const moduleUrl = new URL('../lib/inbound-authority.mjs', import.meta.url).href;
  const source = execFileSync(process.execPath, ['--input-type=module','-e',
    `import {provisionAuthorityScript} from ${JSON.stringify(moduleUrl)}; process.stdout.write(await provisionAuthorityScript(process.argv[1]));`, extension],
    {env:{...process.env,CRISP_HOME:path.join(tmp,'second-data')},encoding:'utf8'});
  const second = extractPublic(source); assert.notEqual(first.x + first.y, second.x + second.y);
});

test('native issuer returns fixed, short-lived room/UUID-bound WebCrypto-compatible proofs', async () => {
  await install({ extension, support });
  const algo = { name: 'ECDSA', namedCurve: 'P-256' };
  const key = await webcrypto.subtle.importKey('jwk', extractPublic(await fs.readFile(script, 'utf8')), algo, false, ['verify']);
  const before = Date.now(), proof = await request(req);
  assert.deepEqual(Object.keys(proof).sort(), ['expires','ok','signature']); assert.equal(proof.ok, true);
  assert.ok(Number.isSafeInteger(proof.expires) && proof.expires >= before + 30_000 && proof.expires <= Date.now() + 30_000);
  assert.match(proof.signature, /^[A-Za-z0-9_-]{86}$/); const sig = Buffer.from(proof.signature, 'base64url'); assert.equal(sig.length, 64);
  const verify = (room, uuid, expires, signature = sig) => webcrypto.subtle.verify({name:'ECDSA', hash:'SHA-256'}, key, signature,
    Buffer.from(`crisp-inbound-v1:${room}:${uuid}:${expires}`, 'ascii'));
  assert.ok(await verify(req.room, req.key, proof.expires));
  assert.equal(await verify('abc-defg-hik',req.key,proof.expires), false);
  assert.equal(await verify(req.room,randomUUID(),proof.expires), false);
  assert.equal(await verify(req.room,req.key,proof.expires + 1), false);
  sig[0] ^= 1; assert.equal(await verify(req.room,req.key,proof.expires), false);
  assert.deepEqual(await request(req, `chrome-extension://${'a'.repeat(32)}/`), {error:'Extension origin denied.'});
});

test('request shape cannot choose arbitrary bytes, separators, expiry, UUID type, or key type', async () => {
  for (const patch of [{room:null},{room:['abc-defg-hij']},{room:'ABC-defg-hij'},{room:'abc-defg-hij\n'},
    {room:'abc:defg:hij'},{key:req.key+'\n'},{key:123},{key:['00000000-0000-4000-8000-000000000000'] },
    {key:'00000000-0000-4000-c000-000000000000'},{key:'00000000-0000-5000-8000-000000000000'},
    {expires:Date.now()+1e6},{payload:'anything'},{signature:'yes'},{algorithm:'none'},{room:undefined},{key:undefined}]) {
    assert.deepEqual(await request({...req,...patch}), denied);
  }
});

test('existing unusable key is rejected at install and signing time, never silently replaced', async () => {
  await install({ extension, support });
  await fs.chmod(file, 0o644);
  try { await assert.rejects(provisionAuthorityScript(extension)); assert.deepEqual(await request(req), denied); }
  finally { await fs.chmod(file, 0o600); }
  const saved = file + '.original'; await fs.rename(file,saved);
  try {
    await fs.symlink(saved,file);
    await assert.rejects(provisionAuthorityScript(extension)); assert.deepEqual(await request(req), denied);
    assert.ok((await fs.lstat(file)).isSymbolicLink()); await fs.unlink(file);
    await fs.writeFile(file,'not a valid key',{mode:0o600});
    await assert.rejects(provisionAuthorityScript(extension)); assert.deepEqual(await request(req), denied);
    assert.equal(await fs.readFile(file,'utf8'),'not a valid key');
  } finally { await fs.rm(file,{force:true}); await fs.rename(saved,file); }
});

test('private home and public asset reject symlinks, with no writes through them', async () => {
  const saved = home + '.original'; await fs.rename(home,saved); await fs.symlink(saved,home);
  try { await assert.rejects(provisionAuthorityScript(extension)); await assert.rejects(authorizeInbound(req)); }
  finally { await fs.unlink(home); await fs.rename(saved,home); }
  const before = await fs.readFile(script,'utf8'); await fs.unlink(script);
  const outside = path.join(tmp,'not-an-extension-script'); await fs.writeFile(outside,'original'); await fs.symlink(outside,script);
  try { await assert.rejects(install({extension,support})); assert.equal(await fs.readFile(outside,'utf8'),'original'); }
  finally { await fs.unlink(script); await fs.writeFile(script,before); }
});
