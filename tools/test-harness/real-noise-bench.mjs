#!/usr/bin/env node
// Real-world public-domain background noise benchmark for Crisp Local.
// Evaluates compiled native DSP binaries (Werman `clean`, Werman `room-focus`,
// and optionally `audio/live-df/crisp-df` when present) against verified CC0 /
// Public Domain audio clips in tools/test-harness/noise-pack/.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');
const NOISE_PACK_DIR = path.join(__dirname, 'noise-pack');
const MANIFEST_PATH = path.join(NOISE_PACK_DIR, 'manifest.json');
const WERMAN_FILTER = path.join(ROOT, 'audio/live-mic/.build/werman/filter');
const CRISP_DF_BIN = path.join(ROOT, 'audio/live-df/crisp-df');

const RATE = 48000;
const WERMAN_DELAY = 1440; // 30 ms Werman RNNoise/AEC lookahead alignment
const TARGET_SPEECH_RMS = 0.126; // ~ -18.0 dBFS

function parseArgs(argv) {
  const opts = {
    speechPath: null,
    saveAbDir: null,
    snrOverride: null,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--speech' && argv[i + 1]) {
      opts.speechPath = path.resolve(argv[++i]);
    } else if (a === '--save-ab' && argv[i + 1]) {
      opts.saveAbDir = path.resolve(argv[++i]);
    } else if (a === '--snr' && argv[i + 1]) {
      opts.snrOverride = Number(argv[++i]);
      assert(Number.isFinite(opts.snrOverride), '--snr must be a finite number');
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--help' || a === '-h') {
      console.log(`Usage: node tools/test-harness/real-noise-bench.mjs [options]

Options:
  --speech <wav>     Custom clean English speech WAV (defaults to macOS 'say -v Samantha')
  --save-ab <dir>    Save Before/After listening WAVs into <dir>
  --snr <db>         Override SNR (dB) for non-speech noise clips
  --json             Print machine-readable JSON summary in addition to table
  -h, --help         Show this help
`);
      process.exit(0);
    }
  }
  return opts;
}

function toDb(linear) {
  return linear > 1e-7 ? 20 * Math.log10(linear) : -140;
}

function rmsSlice(buf, start = 0, end = buf.length) {
  const s = Math.max(0, start);
  const e = Math.min(buf.length, end);
  const n = Math.max(1, e - s);
  let sq = 0;
  for (let i = s; i < e; i++) sq += buf[i] * buf[i];
  return Math.sqrt(sq / n);
}

/**
 * Active-frame RMS (top 50% loudest 50ms frames) so transient noises like dog barks
 * and keyboard typing are calibrated realistically rather than inflated by silences.
 */
function activeRms(buf) {
  const frameLen = Math.round(0.05 * RATE);
  const nFrames = Math.floor(buf.length / frameLen);
  if (nFrames < 2) return rmsSlice(buf);
  const vals = [];
  for (let f = 0; f < nFrames; f++) {
    const r = rmsSlice(buf, f * frameLen, (f + 1) * frameLen);
    vals.push(r);
  }
  vals.sort((a, b) => b - a);
  const top = vals.slice(0, Math.max(1, Math.floor(vals.length * 0.5)));
  let sq = 0;
  for (const v of top) sq += v * v;
  return Math.sqrt(sq / top.length);
}

function correlationWithLag(ref, test, maxLag = 960) {
  const len = Math.min(ref.length, test.length);
  let best = -1;
  // Coarse step 16 samples, then refine +/- 16 around best
  let bestLag = 0;
  for (let lag = -maxLag; lag <= maxLag; lag += 16) {
    const c = corrAtLag(ref, test, len, lag);
    if (c > best) {
      best = c;
      bestLag = lag;
    }
  }
  for (let lag = bestLag - 16; lag <= bestLag + 16; lag++) {
    const c = corrAtLag(ref, test, len, lag);
    if (c > best) best = c;
  }
  return best;
}

function corrAtLag(ref, test, len, lag) {
  const start = Math.max(0, -lag);
  const end = Math.min(len, len - lag);
  let aa = 0;
  let bb = 0;
  let ab = 0;
  for (let i = start; i < end; i++) {
    const x = ref[i];
    const y = test[i + lag];
    aa += x * x;
    bb += y * y;
    ab += x * y;
  }
  return aa > 1e-12 && bb > 1e-12 ? ab / Math.sqrt(aa * bb) : 0;
}

function readWav16Mono48k(filePath) {
  const buf = fs.readFileSync(filePath);
  assert(buf.toString('ascii', 0, 4) === 'RIFF', `Not a RIFF WAV: ${filePath}`);
  assert(buf.toString('ascii', 8, 12) === 'WAVE', `Not a WAVE file: ${filePath}`);

  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bitsPerSample = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = size;
      break;
    }
    offset = body + size + (size % 2);
  }

  assert(dataOffset > 0, `Missing data chunk in ${filePath}`);
  assert.equal(sampleRate, RATE, `Expected 48kHz WAV (${filePath}), got ${sampleRate}`);
  assert.equal(channels, 1, `Expected mono WAV (${filePath}), got ${channels} channels`);
  assert.equal(bitsPerSample, 16, `Expected 16-bit PCM WAV (${filePath}), got ${bitsPerSample}-bit`);

  const nSamples = Math.floor(dataSize / 2);
  const out = new Float32Array(nSamples);
  for (let i = 0; i < nSamples; i++) {
    out[i] = buf.readInt16LE(dataOffset + i * 2) / 32768;
  }
  return out;
}

function writeWav16(filePath, samples, sampleRate = RATE) {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  fs.writeFileSync(filePath, buf);
}

function makeFallbackSpeech(seconds = 4.5) {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  let phase = 0;
  let rng = 1337 >>> 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 1.7 * t)) ** 0.7;
    const f0 = 135 + 24 * Math.sin(2 * Math.PI * 2.1 * t);
    phase += (2 * Math.PI * f0) / RATE;
    let s = 0;
    for (let k = 1; k <= 32; k++) {
      const f = k * f0;
      const g = (c, w) => Math.exp(-(((f - c) / w) ** 2));
      s += (0.14 / k + g(540, 95) + 0.55 * g(1560, 170) + 0.25 * g(2420, 220)) * Math.sin(k * phase);
    }
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const fricative = 0.015 * (rng / 4294967296 - 0.5) * (1 - syllable);
    out[i] = Math.max(-0.95, Math.min(0.95, s * 0.16 * syllable + fricative));
  }
  return out;
}

function loadOrGenerateSpeech(customPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-real-bench-'));
  const wav48 = path.join(tmpDir, 'speech_48k.wav');
  let label = customPath ? path.basename(customPath) : 'macOS Samantha (en_US)';
  try {
    let raw = null;
    if (customPath) {
      assert(fs.existsSync(customPath), `Speech file not found: ${customPath}`);
      const conv = spawnSync('ffmpeg', [
        '-y', '-loglevel', 'error', '-i', customPath,
        '-ac', '1', '-ar', String(RATE), '-sample_fmt', 's16', '-t', '6', wav48,
      ]);
      assert.equal(conv.status, 0, `ffmpeg conversion failed: ${conv.stderr?.toString()}`);
      raw = readWav16Mono48k(wav48);
    } else {
      const aiff = path.join(tmpDir, 'samantha.aiff');
      const text =
        'Good morning everyone. Today we are testing live background noise suppression across real world distractions in our office.';
      const sayRes = spawnSync('/usr/bin/say', ['-v', 'Samantha', '-r', '175', '-o', aiff, text]);
      if (sayRes.status === 0 && fs.existsSync(aiff) && fs.statSync(aiff).size > 8192) {
        const conv = spawnSync('ffmpeg', [
          '-y', '-loglevel', 'error', '-i', aiff,
          '-ac', '1', '-ar', String(RATE), '-sample_fmt', 's16', wav48,
        ]);
        if (conv.status === 0) {
          const cand = readWav16Mono48k(wav48);
          if (cand.length >= RATE && activeRms(cand) > 0.002) {
            raw = cand;
          }
        }
      }
      if (!raw) {
        label = 'synthetic formant fallback (say unavailable in current session)';
        raw = makeFallbackSpeech(4.5);
      }
    }
    // Trim leading/trailing silence and normalize active speech RMS to -18 dBFS
    let start = 0;
    let end = raw.length;
    while (start < raw.length && Math.abs(raw[start]) < 0.005) start++;
    while (end > start && Math.abs(raw[end - 1]) < 0.005) end--;
    const trimmed = raw.slice(Math.max(0, start - 1200), Math.min(raw.length, end + 1200));
    const curRms = activeRms(trimmed);
    const scale = TARGET_SPEECH_RMS / Math.max(curRms, 1e-6);
    const norm = new Float32Array(trimmed.length);
    for (let i = 0; i < trimmed.length; i++) {
      norm[i] = Math.max(-0.95, Math.min(0.95, trimmed[i] * scale));
    }
    return { samples: norm, label };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runWerman(samples, mode = 'clean') {
  assert(fs.existsSync(WERMAN_FILTER), `Missing ${WERMAN_FILTER}; run make -C audio/live-mic werman`);
  const paddedLen = Math.ceil((samples.length + WERMAN_DELAY) / 960) * 960;
  const padded = new Float32Array(paddedLen);
  padded.set(samples);
  const res = spawnSync(WERMAN_FILTER, [], {
    input: Buffer.from(padded.buffer),
    env: { ...process.env, CRISP_MIC_MODE: mode },
    maxBuffer: 128 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  assert.equal(res.status, 0, `werman (${mode}) failed: ${res.stderr?.toString()}`);
  const raw = new Float32Array(res.stdout.buffer, res.stdout.byteOffset, paddedLen);
  return raw.slice(WERMAN_DELAY, WERMAN_DELAY + samples.length);
}

function detectCrispDf() {
  if (!fs.existsSync(CRISP_DF_BIN)) return null;
  try {
    fs.accessSync(CRISP_DF_BIN, fs.constants.X_OK);
  } catch {
    return null;
  }
  const chk = spawnSync(CRISP_DF_BIN, ['--check'], { encoding: 'utf8', timeout: 8000 });
  if (chk.status === 0) {
    return { mode: 'wav-benchmark', bin: CRISP_DF_BIN };
  }
  return null;
}

function runCrispDf(dfInfo, samples) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-df-bench-'));
  try {
    const inWav = path.join(tmpDir, 'in.wav');
    const outWav = path.join(tmpDir, 'out.wav');
    writeWav16(inWav, samples, RATE);
    const res = spawnSync(dfInfo.bin, ['--benchmark', '--input', inWav, '--output', outWav], {
      encoding: 'utf8',
      timeout: 30000,
    });
    if (res.error || res.status !== 0 || !fs.existsSync(outWav)) return null;
    const out = readWav16Mono48k(outWav);
    if (out.length >= samples.length) return out.slice(0, samples.length);
    const full = new Float32Array(samples.length);
    full.set(out);
    return full;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function tileToLength(src, targetLen) {
  const out = new Float32Array(targetLen);
  for (let i = 0; i < targetLen; i++) {
    out[i] = src[i % src.length];
  }
  return out;
}

/**
 * Build realistic test timeline for one noise clip:
 *  - [0.0s .. 0.4s]: noise-only lead-in
 *  - [0.4s .. 0.4s + speechLen]: primary English speech + scaled noise at target SNR
 *    (establishes primary voice reference AND measures speech preservation under noise)
 *  - [speechEnd + 0.3s .. speechEnd + 0.3s + noiseEvalLen]: noise-only (primary silent)
 *    (measures exact noise / secondary-voice attenuation dB)
 */
function buildScenarioMix(speech, noiseRaw, snrDb, role) {
  const leadSamples = Math.round(0.4 * RATE);
  const gapSamples = Math.round(0.3 * RATE);
  const speechStart = leadSamples;
  const speechEnd = speechStart + speech.length;
  const noiseEvalStart = speechEnd + gapSamples;
  const noiseEvalLen = Math.min(noiseRaw.length, Math.round(4.0 * RATE));
  const totalLen = noiseEvalStart + noiseEvalLen + Math.round(0.2 * RATE);

  const speechRmsVal = activeRms(speech);
  const noiseRmsVal = activeRms(noiseRaw);
  const targetNoiseRms = speechRmsVal / Math.pow(10, snrDb / 20);
  const noiseGain = targetNoiseRms / Math.max(noiseRmsVal, 1e-6);

  const mix = new Float32Array(totalLen);
  const noiseTrack = new Float32Array(totalLen);

  if (role === 'secondary_voice') {
    // Secondary voice plays cleanly during the primary speaker's pause (simulating
    // a partner talking across the room when you pause), plus light room floor throughout.
    for (let i = 0; i < noiseEvalLen; i++) {
      const s = noiseRaw[i % noiseRaw.length] * noiseGain;
      noiseTrack[noiseEvalStart + i] = s;
      mix[noiseEvalStart + i] += s;
    }
  } else {
    // Continuous real-world noise throughout lead-in, speech overlap, and pause
    const tiled = tileToLength(noiseRaw, totalLen);
    for (let i = 0; i < totalLen; i++) {
      const s = tiled[i] * noiseGain;
      noiseTrack[i] = s;
      mix[i] += s;
    }
  }

  for (let i = 0; i < speech.length; i++) {
    mix[speechStart + i] = Math.max(-0.98, Math.min(0.98, mix[speechStart + i] + speech[i]));
  }

  return {
    mix,
    noiseTrack,
    speechStart,
    speechEnd,
    noiseEvalStart,
    noiseEvalEnd: noiseEvalStart + noiseEvalLen,
  };
}

function evaluateOutput(scenario, speech, out) {
  // Measure noise attenuation over the primary-silent evaluation window
  // Skip first 0.25s of noise window to avoid primary speech release tail
  const evalStart = scenario.noiseEvalStart + Math.round(0.25 * RATE);
  const evalEnd = scenario.noiseEvalEnd - Math.round(0.1 * RATE);
  const noiseInRms = rmsSlice(scenario.mix, evalStart, evalEnd);
  const noiseOutRms = rmsSlice(out, evalStart, evalEnd);
  const attenDb = toDb(noiseInRms / Math.max(noiseOutRms, 1e-7));

  // Measure speech correlation against clean reference during primary speech window
  const outSpeech = out.subarray(scenario.speechStart, scenario.speechEnd);
  const corr = correlationWithLag(speech, outSpeech, 480);

  return { attenDb, corr };
}

function formatAtten(attenDb) {
  // Positive attenDb means noise was reduced (displayed as "-XX.X dB").
  // Negative attenDb means slight gain (displayed as "+X.X dB").
  if (Math.abs(attenDb) < 0.05) return '0.0 dB';
  return attenDb >= 0 ? `-${attenDb.toFixed(1)} dB` : `+${Math.abs(attenDb).toFixed(1)} dB`;
}

function padRight(str, width) {
  return str.length >= width ? str.slice(0, width) : str + ' '.repeat(width - str.length);
}
function padLeft(str, width) {
  return str.length >= width ? str.slice(0, width) : ' '.repeat(width - str.length) + str;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  assert(fs.existsSync(MANIFEST_PATH), `Missing noise-pack manifest: ${MANIFEST_PATH}`);
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  assert(Array.isArray(manifest.clips) && manifest.clips.length > 0, 'manifest.json has no clips');

  if (opts.saveAbDir) {
    fs.mkdirSync(opts.saveAbDir, { recursive: true });
  }

  const { samples: speech, label: speechLabel } = loadOrGenerateSpeech(opts.speechPath);
  const dfInfo = detectCrispDf();

  const rows = [];
  for (const clip of manifest.clips) {
    const clipPath = path.join(NOISE_PACK_DIR, clip.file);
    assert(fs.existsSync(clipPath), `Missing noise clip: ${clipPath}`);
    const noiseRaw = readWav16Mono48k(clipPath);
    const snrDb =
      clip.bench_role === 'secondary_voice'
        ? clip.bench_snr_db
        : opts.snrOverride !== null
          ? opts.snrOverride
          : clip.bench_snr_db;

    const scenario = buildScenarioMix(speech, noiseRaw, snrDb, clip.bench_role);
    const outClean = runWerman(scenario.mix, 'clean');
    const outFocus = runWerman(scenario.mix, 'room-focus');
    const mClean = evaluateOutput(scenario, speech, outClean);
    const mFocus = evaluateOutput(scenario, speech, outFocus);

    let mDf = null;
    let outDf = null;
    if (dfInfo) {
      outDf = runCrispDf(dfInfo, scenario.mix);
      if (outDf) mDf = evaluateOutput(scenario, speech, outDf);
    }

    if (opts.saveAbDir) {
      const gap = Math.round(0.6 * RATE);
      const abClean = new Float32Array(scenario.mix.length * 2 + gap);
      abClean.set(scenario.mix, 0);
      abClean.set(outClean, scenario.mix.length + gap);
      writeWav16(path.join(opts.saveAbDir, `ab-${clip.id}-clean.wav`), abClean);

      const abFocus = new Float32Array(scenario.mix.length * 2 + gap);
      abFocus.set(scenario.mix, 0);
      abFocus.set(outFocus, scenario.mix.length + gap);
      writeWav16(path.join(opts.saveAbDir, `ab-${clip.id}-room-focus.wav`), abFocus);

      writeWav16(path.join(opts.saveAbDir, `noisy-${clip.id}.wav`), scenario.mix);
      writeWav16(path.join(opts.saveAbDir, `clean-${clip.id}-room-focus.wav`), outFocus);
    }

    rows.push({
      id: clip.id,
      category: clip.category,
      role: clip.bench_role,
      snrDb,
      clean: mClean,
      focus: mFocus,
      df: mDf,
    });
  }

  // Print crisp comparison table
  console.log('\nCrisp Local — Real Public-Domain Background Noise Benchmark (48 kHz mono)');
  console.log(`Speech ref: ${speechLabel} (${(speech.length / RATE).toFixed(2)}s, -18.0 dBFS active)`);
  console.log(`Engines:    Werman clean | Werman room-focus${dfInfo ? ' | crisp-df' : ' | crisp-df (not built — skipped)'}\n`);

  const hasDf = rows.some((r) => r.df !== null);
  const header =
    padRight('Clip', 18) +
    padLeft('SNR', 7) +
    '  | ' +
    padLeft('Clean Atten', 12) +
    padLeft('Clean Corr', 11) +
    '  | ' +
    padLeft('Focus Atten', 12) +
    padLeft('Focus Corr', 11) +
    (hasDf ? '  | ' + padLeft('DF Atten', 10) + padLeft('DF Corr', 9) : '');
  console.log(header);
  console.log('-'.repeat(header.length));

  for (const r of rows) {
    const line =
      padRight(r.id, 18) +
      padLeft(`${r.snrDb >= 0 ? '+' : ''}${r.snrDb} dB`, 7) +
      '  | ' +
      padLeft(formatAtten(r.clean.attenDb), 12) +
      padLeft(r.clean.corr.toFixed(3), 11) +
      '  | ' +
      padLeft(formatAtten(r.focus.attenDb), 12) +
      padLeft(r.focus.corr.toFixed(3), 11) +
      (hasDf && r.df
        ? '  | ' + padLeft(formatAtten(r.df.attenDb), 10) + padLeft(r.df.corr.toFixed(3), 9)
        : '');
    console.log(line);
  }

  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const noiseRows = rows.filter((r) => r.role !== 'secondary_voice');
  const secRow = rows.find((r) => r.role === 'secondary_voice');

  const avgCleanAtten = avg(noiseRows.map((r) => r.clean.attenDb));
  const avgCleanCorr = avg(noiseRows.map((r) => r.clean.corr));
  const avgFocusAtten = avg(noiseRows.map((r) => r.focus.attenDb));
  const avgFocusCorr = avg(noiseRows.map((r) => r.focus.corr));

  console.log('-'.repeat(header.length));
  console.log(
    padRight('Avg (non-speech)', 18) +
      padLeft('', 7) +
      '  | ' +
      padLeft(formatAtten(avgCleanAtten), 12) +
      padLeft(avgCleanCorr.toFixed(3), 11) +
      '  | ' +
      padLeft(formatAtten(avgFocusAtten), 12) +
      padLeft(avgFocusCorr.toFixed(3), 11) +
      (hasDf
        ? '  | ' +
          padLeft(formatAtten(avg(noiseRows.map((r) => r.df.attenDb))), 10) +
          padLeft(avg(noiseRows.map((r) => r.df.corr)).toFixed(3), 9)
        : '')
  );

  if (opts.saveAbDir) {
    console.log(`\nSaved Before/After listening WAVs in: ${opts.saveAbDir}`);
  }

  // Sanity assertions against real audio
  const failures = [];
  if (avgCleanAtten < 10) failures.push(`Average clean noise attenuation too low: ${avgCleanAtten.toFixed(1)} dB`);
  if (avgFocusAtten < 12) failures.push(`Average room-focus noise attenuation too low: ${avgFocusAtten.toFixed(1)} dB`);
  if (avgCleanCorr < 0.70) failures.push(`Average clean speech correlation too low: ${avgCleanCorr.toFixed(3)}`);
  if (avgFocusCorr < 0.65) failures.push(`Average room-focus speech correlation too low: ${avgFocusCorr.toFixed(3)}`);
  if (secRow && secRow.focus.attenDb <= secRow.clean.attenDb + 2.0) {
    failures.push(
      `room-focus did not meaningfully outperform clean on secondary-voice (${secRow.focus.attenDb.toFixed(1)} vs ${secRow.clean.attenDb.toFixed(1)} dB)`
    );
  }

  if (opts.json) {
    console.log('\n' + JSON.stringify({ rows, avgCleanAtten, avgFocusAtten, avgCleanCorr, avgFocusCorr, failures }, null, 2));
  }

  if (failures.length > 0) {
    console.error('\nBENCHMARK FAILED:');
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log('\nPASS: All real-world noise pack benchmarks verified.');
}

main();
