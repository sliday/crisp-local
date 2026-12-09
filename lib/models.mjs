import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { home } from './store.mjs';
import { nativeOllama } from '../review/review.mjs';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const DEFAULT_CLEANUP_PROMPT =
  'Fix punctuation, capitalization, filler words, and obvious speech-recognition errors (including technical terms, names, and mixed-language phrases) while preserving exact meaning, original language(s), and speaker intent. Never summarize, omit details, or invent facts.';

export const SAFE_WHISPER_FILE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.bin$/;
export const SAFE_OLLAMA_TAG = /^(?:hf\.co\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+|[a-z0-9][a-z0-9._-]*):[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const EMBEDDING_ONLY = /(?:^|\/)(?:embedding|nomic-embed|mxbai-embed|bge-|snowflake-arctic-embed|all-minilm|phonon)/i;

export function whisperModelDirs() {
  const dirs = [];
  if (process.env.CRISP_WHISPER_DIR) dirs.push(path.resolve(process.env.CRISP_WHISPER_DIR));
  dirs.push(
    path.join(home, 'WhisperModels'),
    path.join(os.homedir(), 'Library', 'Application Support', 'com.prakashjoshipax.VoiceInk', 'WhisperModels'),
    path.join(os.homedir(), '.cache', 'whisper'),
  );
  return [...new Set(dirs)];
}

export function findWhisperCli() {
  for (const p of ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli']) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch { /* next */ }
  }
  return null;
}

export async function listWhisperModels() {
  const seen = new Map();
  for (const dir of whisperModelDirs()) {
    let entries;
    try {
      const st = await fsp.lstat(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      entries = await fsp.readdir(dir);
    } catch { continue; }
    for (const name of entries) {
      if (!SAFE_WHISPER_FILE.test(name) || seen.has(name)) continue;
      const full = path.join(dir, name);
      try {
        const st = await fsp.lstat(full);
        if (!st.isFile() || st.isSymbolicLink() || st.size < 10 * 1024 * 1024) continue;
        seen.set(name, { name, path: full, sizeMB: Math.round(st.size / (1024 * 1024)) });
      } catch { /* skip unreadable */ }
    }
  }
  return {
    cli: findWhisperCli(),
    models: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export async function resolveWhisperModelPath(preferred = '') {
  const { cli, models } = await listWhisperModels();
  if (!cli) throw Error('whisper-cli is not installed (install via: brew install whisper-cpp)');
  if (preferred) {
    if (!SAFE_WHISPER_FILE.test(preferred)) throw Error('Invalid Whisper model filename');
    const hit = models.find(m => m.name === preferred);
    if (!hit) throw Error(`Local Whisper model not found: ${preferred}`);
    return { cli, model: hit };
  }
  if (!models.length) {
    throw Error('No local Whisper .bin models found. Place a ggml-*.bin model in ~/Library/Application Support/CrispLocal/WhisperModels or VoiceInk WhisperModels.');
  }
  return { cli, model: models[0] };
}

export function hasParakeetV3() {
  const exe = path.join(repoRoot, 'asr', '.build', 'release', 'LocalASR');
  const modelDir = process.env.CRISP_PARAKEET_MODEL ||
    path.join(os.homedir(), 'Library', 'Application Support', 'FluidAudio', 'Models', 'parakeet-tdt-0.6b-v3');
  try {
    fs.accessSync(exe, fs.constants.X_OK);
    for (const f of ['Encoder.mlmodelc', 'Decoder.mlmodelc', 'Preprocessor.mlmodelc', 'JointDecisionv3.mlmodelc', 'parakeet_vocab.json']) {
      fs.accessSync(path.join(modelDir, f));
    }
    return true;
  } catch {
    return false;
  }
}

export function verifyLocalOllamaModel(model, root = path.join(os.homedir(), '.ollama', 'models')) {
  if (typeof model !== 'string' || !SAFE_OLLAMA_TAG.test(model) || /cloud/i.test(model) || model.includes('..')) {
    throw Error('Not a valid local Ollama model tag');
  }
  const colon = model.lastIndexOf(':');
  const repo = model.slice(0, colon);
  const tag = model.slice(colon + 1);
  let manifestPath;
  if (repo.startsWith('hf.co/')) {
    const parts = repo.split('/');
    if (parts.length !== 3) throw Error('Invalid HF Ollama model path');
    manifestPath = path.join(root, 'manifests', 'hf.co', parts[1], parts[2], tag);
  } else {
    manifestPath = path.join(root, 'manifests', 'registry.ollama.ai', 'library', repo, tag);
  }
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(m.layers) || !m.layers.some(l => /\.image\.(tensor|model)$/.test(l.mediaType))) {
    throw Error('No local model weights in Ollama manifest');
  }
  for (const l of [...m.layers, m.config]) {
    if (!/^sha256:[a-f0-9]{64}$/.test(l?.digest) || !Number.isSafeInteger(l.size) || l.size < 0) {
      throw Error('Invalid Ollama manifest layer');
    }
    const blob = path.join(root, 'blobs', l.digest.replace(':', '-'));
    const st = fs.statSync(blob);
    if (!st.isFile() || st.size !== l.size) throw Error('Incomplete local Ollama model cache');
  }
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'blobs', m.config.digest.replace(':', '-')), 'utf8'));
  if (cfg.remote_host || cfg.remote_model) throw Error('Remote Ollama model config refused');
  return m.config.digest;
}

function getOllamaTags(timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const req = http.request(
      { hostname: '127.0.0.1', port: 11434, path: '/api/tags', method: 'GET', agent: false },
      res => {
        if (res.statusCode !== 200) { res.resume(); return reject(Error('Ollama HTTP ' + res.statusCode)); }
        res.setEncoding('utf8');
        res.on('data', c => { buf += c; if (buf.length > 1e6) req.destroy(Error('Oversize tags reply')); });
        res.on('end', () => { try { resolve(JSON.parse(buf)); } catch { reject(Error('Invalid tags JSON')); } });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    const timer = setTimeout(() => req.destroy(Error('Timeout')), timeoutMs);
    req.on('close', () => clearTimeout(timer));
    req.end();
  });
}

export async function listOllamaModels({ verifyProcess = true, modelsRoot } = {}) {
  try {
    if (verifyProcess) nativeOllama();
    const res = await getOllamaTags();
    const list = Array.isArray(res?.models) ? res.models : [];
    const out = [];
    for (const item of list) {
      const name = typeof item?.name === 'string' ? item.name : '';
      if (!name || EMBEDDING_ONLY.test(name)) continue;
      try {
        verifyLocalOllamaModel(name, modelsRoot);
        out.push({
          name,
          sizeGB: Number.isFinite(item.size) ? Number((item.size / 1e9).toFixed(1)) : null,
        });
      } catch { /* skip non-local or incomplete models */ }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export async function discoverLocalModels() {
  const [whisper, ollama] = await Promise.all([listWhisperModels(), listOllamaModels()]);
  return {
    parakeetReady: hasParakeetV3(),
    whisperCli: Boolean(whisper.cli),
    whisperModels: whisper.models.map(m => ({ name: m.name, sizeMB: m.sizeMB })),
    ollamaModels: ollama,
    defaultCleanupPrompt: DEFAULT_CLEANUP_PROMPT,
  };
}
