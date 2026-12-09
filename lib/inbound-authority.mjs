import { constants as F, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { home } from './store.mjs';

const filename = 'meet-inbound-signing-v1.pk8';
const project = fileURLToPath(new URL('../', import.meta.url));
export const authorityScript = 'meet-authority.js';
const ttl = 30_000;

// Only installation may bootstrap the signer. Never create it in the extension
// or project (including when reached through a symlink) where it could ship.
async function keyPath(install, extension) {
  if (install) await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const st = await fs.lstat(home);
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077)) {
    throw Error('CRISP_HOME must be a private, user-owned directory (0700), not a symlink.');
  }
  const canonical = await fs.realpath(home);
  for (const root of [project, ...(extension ? [extension] : [])]) {
    const rel = path.relative(await fs.realpath(root), canonical);
    if (!rel || !(rel === '..' || rel.startsWith('..' + path.sep))) throw Error('Keep CRISP_HOME outside the project and extension.');
  }
  return path.join(canonical, filename);
}

async function readKey(file) {
  const handle = await fs.open(file, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o600 || st.size < 1 || st.size > 4096) {
      throw Error('Unsafe Meet authority key file: expected an owner-only regular file (0600).');
    }
    const bytes = await handle.readFile();
    try {
      const key = createPrivateKey({ key: bytes, format: 'der', type: 'pkcs8' });
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw Error('Invalid Meet authority key type.');
      return key;
    } finally { bytes.fill(0); }
  } finally { await handle.close(); }
}

async function installKey(file) {
  try { return await readKey(file); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  // link() atomically publishes a complete file without replacing an authority
  // created by another installer. Never rename over a bad or preexisting key.
  const tmp = `${file}.${randomUUID()}.tmp`;
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const bytes = privateKey.export({ format: 'der', type: 'pkcs8' });
    try { await handle.writeFile(bytes); await handle.sync(); } finally { bytes.fill(0); }
    try { await fs.link(tmp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  } finally { try { await handle.close(); } finally { await fs.unlink(tmp); } }
  return readKey(file);
}

export async function provisionAuthorityScript(extension) {
  const privateKey = await installKey(await keyPath(true, extension));
  const { kty, crv, x, y } = createPublicKey(privateKey).export({ format: 'jwk' });
  const jwk = { kty, crv, x, y };
  return `// Generated for this local install. Public verification key only.\nObject.defineProperty(globalThis, '__crispMeetAuthorityV1', { value: Object.freeze(${JSON.stringify(jwk)}), writable: false, configurable: false });\n`;
}

export async function authorizeInbound(req) {
  // Build the message, timestamp and domain separator here. No caller-supplied
  // bytes, expiry, context or alternate algorithms enter this signing oracle.
  if (!req || req.op !== 'authorize-inbound' || Object.keys(req).length !== 3 ||
      typeof req.room !== 'string' || req.room.length !== 12 || !/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(req.room) ||
      typeof req.key !== 'string' || req.key.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(req.key)) {
    throw Error('Invalid inbound authorization request.');
  }
  const privateKey = await readKey(await keyPath(false));
  const expires = Date.now() + ttl;
  const message = Buffer.from(`crisp-inbound-v1:${req.room}:${req.key}:${expires}`, 'ascii');
  const signature = sign('sha256', message, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return { expires, signature };
}
