import { promises as fs, constants as F } from 'node:fs';
import path from 'node:path';
import { home, atomic } from './store.mjs';
import { SAFE_WHISPER_FILE, SAFE_OLLAMA_TAG } from './models.mjs';

export const settingsPath = () => path.join(home, 'settings.json');

export const DEFAULT_SETTINGS = Object.freeze({
  autoIngest: false,
  asrEngine: 'parakeet',
  whisperModel: '',
  cleanupModel: '',
  cleanupPrompt: '',
  reviewModel: '',
});

const ALLOWED_KEYS = new Set(Object.keys(DEFAULT_SETTINGS));
const ASR_ENGINES = new Set(['parakeet', 'whisper']);
const MAX_PROMPT_CHARS = 2000;

function sanitize(raw) {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  if (typeof raw.autoIngest === 'boolean') out.autoIngest = raw.autoIngest;
  if (typeof raw.asrEngine === 'string' && ASR_ENGINES.has(raw.asrEngine)) out.asrEngine = raw.asrEngine;
  if (typeof raw.whisperModel === 'string' && (raw.whisperModel === '' || SAFE_WHISPER_FILE.test(raw.whisperModel))) {
    out.whisperModel = raw.whisperModel;
  }
  if (typeof raw.cleanupModel === 'string' && (raw.cleanupModel === '' || (SAFE_OLLAMA_TAG.test(raw.cleanupModel) && !/cloud/i.test(raw.cleanupModel)))) {
    out.cleanupModel = raw.cleanupModel;
  }
  if (typeof raw.reviewModel === 'string' && (raw.reviewModel === '' || (SAFE_OLLAMA_TAG.test(raw.reviewModel) && !/cloud/i.test(raw.reviewModel)))) {
    out.reviewModel = raw.reviewModel;
  }
  if (typeof raw.cleanupPrompt === 'string' && raw.cleanupPrompt.length <= MAX_PROMPT_CHARS) {
    out.cleanupPrompt = raw.cleanupPrompt.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  }
  return out;
}

export async function readSettings() {
  let fh;
  try {
    fh = await fs.open(settingsPath(), F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
    const st = await fh.stat();
    if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o077) || st.size > 16384) {
      return { ...DEFAULT_SETTINGS };
    }
    const raw = await fh.readFile('utf8');
    return sanitize(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  } finally {
    await fh?.close();
  }
}

export async function writeSettings(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Error('Invalid settings payload');
  }
  const keys = Object.keys(patch);
  if (!keys.length || keys.some(k => !ALLOWED_KEYS.has(k))) {
    throw Error('Unsupported settings fields');
  }
  if (Object.hasOwn(patch, 'autoIngest') && typeof patch.autoIngest !== 'boolean') {
    throw Error('autoIngest must be boolean');
  }
  if (Object.hasOwn(patch, 'asrEngine') && (typeof patch.asrEngine !== 'string' || !ASR_ENGINES.has(patch.asrEngine))) {
    throw Error('asrEngine must be parakeet or whisper');
  }
  if (Object.hasOwn(patch, 'whisperModel')) {
    if (typeof patch.whisperModel !== 'string' || (patch.whisperModel !== '' && !SAFE_WHISPER_FILE.test(patch.whisperModel))) {
      throw Error('Invalid whisperModel filename');
    }
  }
  if (Object.hasOwn(patch, 'cleanupModel')) {
    if (typeof patch.cleanupModel !== 'string' || (patch.cleanupModel !== '' && (!SAFE_OLLAMA_TAG.test(patch.cleanupModel) || /cloud/i.test(patch.cleanupModel)))) {
      throw Error('Invalid local Ollama cleanupModel tag');
    }
  }
  if (Object.hasOwn(patch, 'reviewModel')) {
    if (typeof patch.reviewModel !== 'string' || (patch.reviewModel !== '' && (!SAFE_OLLAMA_TAG.test(patch.reviewModel) || /cloud/i.test(patch.reviewModel)))) {
      throw Error('Invalid local Ollama reviewModel tag');
    }
  }
  if (Object.hasOwn(patch, 'cleanupPrompt')) {
    if (typeof patch.cleanupPrompt !== 'string' || patch.cleanupPrompt.length > MAX_PROMPT_CHARS) {
      throw Error('cleanupPrompt must be a string up to 2000 characters');
    }
  }

  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const file = settingsPath();
  try {
    const st = await fs.lstat(file);
    if (st.isSymbolicLink() || !st.isFile()) throw Error('Refusing symlinked settings file');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const current = await readSettings();
  const merged = sanitize({ ...current, ...patch });
  await atomic(file, JSON.stringify(merged, null, 2) + '\n');
  return merged;
}
