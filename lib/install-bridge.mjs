import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hostName } from './native-bridge.mjs';
import { authorityScript, provisionAuthorityScript } from './inbound-authority.mjs';

const defaultExtension = fileURLToPath(new URL('../extension', import.meta.url));
const entry = fileURLToPath(new URL('./native-bridge.mjs', import.meta.url));
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
export function originFor(canonicalPath) {
  const hex = createHash('sha256').update(canonicalPath, 'utf8').digest('hex').slice(0, 32);
  return `chrome-extension://${hex.replace(/./g, c => 'abcdefghijklmnop'[parseInt(c, 16)])}/`;
}
async function replace(file, content, mode) {
  // Refuse to follow an existing destination symlink when reinstalling.
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { await fs.writeFile(tmp, content, { flag: 'wx', mode }); await fs.rename(tmp, file); }
  finally { await fs.rm(tmp, { force: true }); }
}
export async function install({ extension = defaultExtension, support = path.join(os.homedir(), 'Library/Application Support') } = {}) {
  const ext = await fs.realpath(extension);
  const manifest = JSON.parse(await fs.readFile(path.join(ext, 'manifest.json'), 'utf8'));
  if (manifest.manifest_version !== 3 || 'key' in manifest) throw Error('Expected the unpacked (path-ID) MV3 extension.');
  // Publish only the verification key beside the unpacked manifest. The
  // observer is registered separately in MAIN at document_start after this JS.
  const publicFile = path.join(ext, authorityScript);
  const existing = await fs.lstat(publicFile).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (existing && !existing.isFile()) throw Error('Expected a regular Meet authority script, not a symlink.');
  const publicScript = await provisionAuthorityScript(ext);
  await replace(publicFile, publicScript, 0o600);
  if (await fs.realpath(publicFile) !== publicFile || (await fs.readFile(publicFile, 'utf8')) !== publicScript) {
    throw Error('Could not verify the installed Meet public authority script.');
  }
  const origin = originFor(ext);
  // A GUI browser does not inherit nvm or shell profiles. Bake in exact absolute
  // paths and pin the same allowed origin independently of all caller argv.
  const node = await fs.realpath(process.execPath);
  const script = await fs.realpath(entry);
  const folder = path.join(support, 'CrispLocal', 'native-messaging');
  const launcher = path.join(folder, 'bridge');
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const dataHome = process.env.CRISP_HOME ? `export CRISP_HOME=${quote(path.resolve(process.env.CRISP_HOME))}\n` : '';
  await replace(launcher, `#!/bin/sh\n${dataHome}exec ${quote(node)} ${quote(script)} ${quote(origin)} "$@"\n`, 0o700);
  const host = { name: hostName, description: 'Pair Crisp Local with its recorder', path: launcher, type: 'stdio', allowed_origins: [origin] };
  for (const browser of ['Aside', 'Google/Chrome']) {
    const dir = path.join(support, browser, 'NativeMessagingHosts');
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await replace(path.join(dir, `${hostName}.json`), JSON.stringify(host, null, 2) + '\n', 0o600);
  }
  return origin;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.platform !== 'darwin' || process.getuid() === 0) throw Error('Run as your normal macOS user, without sudo.');
    if (process.argv.length > 3 || process.argv[2]?.startsWith('-')) throw Error('Usage: bin/install-bridge [unpacked-extension-directory]');
    process.umask(0o077);
    const origin = await install({ extension: process.argv[2] });
    const ext = await fs.realpath(process.argv[2] || defaultExtension);
    console.log(`Installed ${hostName} for Aside and Chrome (${origin}). Verified public Meet authority: ${path.join(ext, authorityScript)}`);
  } catch (e) { console.error('Bridge installation failed:', e.message); process.exitCode = 1; }
}
