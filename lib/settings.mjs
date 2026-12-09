import { promises as fs, constants as F } from 'node:fs';
import path from 'node:path';
import { home, atomic } from './store.mjs';

export const settingsPath = () => path.join(home, 'settings.json');

export async function readSettings() {
  let fh;
  try {
    fh = await fs.open(settingsPath(), F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
    const st = await fh.stat();
    if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o077) || st.size > 4096) {
      return { autoIngest: false };
    }
    const raw = await fh.readFile('utf8');
    const parsed = JSON.parse(raw);
    return { autoIngest: parsed?.autoIngest === true };
  } catch {
    return { autoIngest: false };
  } finally {
    await fh?.close();
  }
}

export async function writeSettings(next) {
  if (!next || typeof next !== 'object' || Array.isArray(next)) {
    throw Error('Invalid settings payload');
  }
  const keys = Object.keys(next);
  if (keys.length !== 1 || keys[0] !== 'autoIngest' || typeof next.autoIngest !== 'boolean') {
    throw Error('Unsupported settings fields');
  }
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const file = settingsPath();
  try {
    const st = await fs.lstat(file);
    if (st.isSymbolicLink() || !st.isFile()) throw Error('Refusing symlinked settings file');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const clean = { autoIngest: next.autoIngest };
  await atomic(file, JSON.stringify(clean, null, 2) + '\n');
  return clean;
}
