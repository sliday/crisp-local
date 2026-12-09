#!/usr/bin/env node
// Immutable mechanical evaluator for Crisp Local noise-removal autoresearch loop.
// Never edit this file mid-experiment so every iteration is apples-to-apples comparable.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NOISE_DIR = path.join(ROOT, 'tools/test-harness/noise-pack');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(NOISE_DIR, 'manifest.json'), 'utf8'));
const REF_SPEECH = path.join(ROOT, 'audio/live-accent/references/neutral-en-us.wav');
const DF_BIN = path.join(ROOT, 'audio/live-df/crisp-df');
const RATE = 48000;

function readWav16Mono48k(p) {
  const b = fs.readFileSync(p);
  let off = 12, dataOff = -1, dataSz = 0;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const sz = b.readUInt32LE(off + 4);
    if (id === 'data') { dataOff = off + 8; dataSz = sz; break; }
    off += 8 + sz + (sz & 1);
  }
  const n = Math.floor(dataSz / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = b.readInt16LE(dataOff + i * 2) / 32768;
  return out;
}

function writeWav16(p, samples) {
  const dataBytes = samples.length * 2;
  const b = Buffer.alloc(44 + dataBytes);
  b.write('RIFF', 0); b.writeUInt32LE(36 + dataBytes, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    b.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  fs.writeFileSync(p, b);
}

function rms(buf, start = 0, end = buf.length) {
  let sq = 0; const n = Math.max(1, end - start);
  for (let i = start; i < end; i++) sq += buf[i] * buf[i];
  return Math.sqrt(sq / n);
}

function activeRms(buf) {
  const fl = 2400; // 50ms
  const vals = [];
  for (let i = 0; i + fl <= buf.length; i += fl) vals.push(rms(buf, i, i + fl));
  vals.sort((a, b) => b - a);
  const top = vals.slice(0, Math.max(1, Math.floor(vals.length * 0.5)));
  return Math.sqrt(top.reduce((s, v) => s + v * v, 0) / top.length);
}

function toDb(lin) { return lin > 1e-7 ? 20 * Math.log10(lin) : -140; }

function maxCorr(ref, test, maxLag = 96) {
  const len = Math.min(ref.length, test.length);
  let best = -1, bestLag = 0;
  const at = lag => {
    const s = Math.max(0, -lag), e = Math.min(len, len - lag);
    let aa = 0, bb = 0, ab = 0;
    for (let i = s; i < e; i++) { const x = ref[i], y = test[i + lag]; aa += x * x; bb += y * y; ab += x * y; }
    return aa > 1e-12 && bb > 1e-12 ? ab / Math.sqrt(aa * bb) : 0;
  };
  for (let l = -maxLag; l <= maxLag; l += 4) { const c = at(l); if (c > best) { best = c; bestLag = l; } }
  for (let l = bestLag - 4; l <= bestLag + 4; l++) { const c = at(l); if (c > best) best = c; }
  return best;
}

function tile(src, n) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = src[i % src.length];
  return out;
}

function runDf(samples, tmpDir, name, extraArgs = []) {
  const inW = path.join(tmpDir, `${name}-in.wav`);
  const outW = path.join(tmpDir, `${name}-out.wav`);
  writeWav16(inW, samples);
  const res = spawnSync(DF_BIN, ['--benchmark', '--input', inW, '--output', outW, ...extraArgs], {
    encoding: 'utf8',
    timeout: 30000,
  });
  if (res.status !== 0) throw new Error(`crisp-df failed on ${name}: ${res.stderr || res.stdout}`);
  const meta = JSON.parse(res.stdout);
  const out = readWav16Mono48k(outW);
  return { out, meta };
}

// Prepare deterministic 48 kHz clean speech clip (3.0s active speech, -18 dBFS)
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-autoresearch-'));
try {
  const speech48Path = path.join(tmpDir, 'speech48.wav');
  const ff = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', REF_SPEECH, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', speech48Path]);
  if (ff.status !== 0) throw new Error('ffmpeg resample failed');
  const rawSp = readWav16Mono48k(speech48Path);
  const speech3s = rawSp.slice(Math.round(0.2 * RATE), Math.round(3.2 * RATE));
  const spScale = 0.126 / Math.max(activeRms(speech3s), 1e-6); // -18 dBFS
  for (let i = 0; i < speech3s.length; i++) speech3s[i] = Math.max(-0.95, Math.min(0.95, speech3s[i] * spScale));

  const extraArgs = process.argv.slice(2);
  const nonSpeechMetrics = [];
  const frameTimes = [];

  for (const clip of MANIFEST.clips) {
    const noiseRaw = readWav16Mono48k(path.join(NOISE_DIR, clip.file));
    if (clip.id === 'secondary-voice') continue;
    const snrDb = clip.id === 'fan-vacuum' ? 0 : 3;
    const targetNoiseRms = 0.126 / (10 ** (snrDb / 20));
    const nScale = targetNoiseRms / Math.max(activeRms(noiseRaw), 1e-6);

    // [1.5s noise | 3.0s speech+noise | 1.5s post-speech noise] = 6.0s
    const total = 6 * RATE;
    const tiled = tile(noiseRaw, total);
    const mix = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      let s = tiled[i] * nScale;
      if (i >= Math.round(1.5 * RATE) && i < Math.round(4.5 * RATE)) s += speech3s[i - Math.round(1.5 * RATE)];
      mix[i] = Math.max(-0.98, Math.min(0.98, s));
    }
    const { out, meta } = runDf(mix, tmpDir, clip.id, extraArgs);
    frameTimes.push(meta.meanFrameMs);

    // Measure noise attenuation on BOTH pre-speech [0.3..1.4s] and post-speech [4.8..5.9s]
    const preIn = rms(mix, Math.round(0.3 * RATE), Math.round(1.4 * RATE));
    const preOut = rms(out, Math.round(0.3 * RATE), Math.round(1.4 * RATE));
    const postIn = rms(mix, Math.round(4.8 * RATE), Math.round(5.9 * RATE));
    const postOut = rms(out, Math.round(4.8 * RATE), Math.round(5.9 * RATE));
    const attenDb = toDb((preIn + postIn) / Math.max(preOut + postOut, 1e-7));
    const corr = maxCorr(speech3s, out.subarray(Math.round(1.5 * RATE), Math.round(4.5 * RATE)));
    nonSpeechMetrics.push({ id: clip.id, attenDb, corr, preAtten: toDb(preIn / Math.max(preOut, 1e-7)), postAtten: toDb(postIn / Math.max(postOut, 1e-7)) });
  }

  // Secondary Voice ("Background speaker") at +15 dB SIR AFTER primary speaker speaks
  const secRaw = readWav16Mono48k(path.join(NOISE_DIR, 'secondary-voice.wav'));
  const secLen = 6 * RATE;
  const secMix = new Float32Array(secLen);
  // 0.3s..3.3s: primary speaker (-18 dBFS)
  secMix.set(speech3s, Math.round(0.3 * RATE));
  // 3.7s..5.9s: distant secondary speaker (-33 dBFS, +15 dB SIR)
  const secTargetRms = 0.126 / (10 ** (15 / 20));
  const secScale = secTargetRms / Math.max(activeRms(secRaw), 1e-6);
  for (let i = Math.round(3.7 * RATE); i < Math.round(5.9 * RATE); i++) {
    secMix[i] += secRaw[(i - Math.round(3.7 * RATE)) % secRaw.length] * secScale;
  }
  const secRes = runDf(secMix, tmpDir, 'secondary-voice', extraArgs);
  frameTimes.push(secRes.meta.meanFrameMs);
  const secIn = rms(secMix, Math.round(3.9 * RATE), Math.round(5.8 * RATE));
  const secOut = rms(secRes.out, Math.round(3.9 * RATE), Math.round(5.8 * RATE));
  const secondaryAttenDb = toDb(secIn / Math.max(secOut, 1e-7));
  const primaryCorrOnSec = maxCorr(speech3s, secRes.out.subarray(Math.round(0.3 * RATE), Math.round(3.3 * RATE)));

  // Solo Soft Whisper (-32 dBFS) — hard continuity guard!
  const whisper = new Float32Array(speech3s.length);
  const wScale = 0.025 / Math.max(activeRms(speech3s), 1e-6);
  for (let i = 0; i < speech3s.length; i++) whisper[i] = speech3s[i] * wScale;
  const wRes = runDf(whisper, tmpDir, 'whisper', extraArgs);
  frameTimes.push(wRes.meta.meanFrameMs);
  const wInRms = rms(whisper, Math.round(0.3 * RATE), whisper.length);
  const wOutRms = rms(wRes.out, Math.round(0.3 * RATE), whisper.length);
  const whisperDiffDb = toDb(wOutRms / Math.max(wInRms, 1e-7));
  const whisperCorr = maxCorr(whisper, wRes.out);

  // Solo Clean Speech (-18 dBFS) — fidelity guard!
  const cRes = runDf(speech3s, tmpDir, 'clean', extraArgs);
  frameTimes.push(cRes.meta.meanFrameMs);
  const cleanCorr = maxCorr(speech3s, cRes.out);
  const cleanGainDb = toDb(rms(cRes.out) / Math.max(rms(speech3s), 1e-7));

  // Aggregate metrics & Composite Score (0..100)
  const avgNonSpeechAtten = nonSpeechMetrics.reduce((s, m) => s + m.attenDb, 0) / nonSpeechMetrics.length;
  const cappedNonSpeechNorm = nonSpeechMetrics.reduce((s, m) => s + Math.min(55, Math.max(0, m.attenDb)) / 55, 0) / nonSpeechMetrics.length;
  const minNonSpeech = nonSpeechMetrics.reduce((a, b) => (a.attenDb < b.attenDb ? a : b));
  const avgSpeechCorr = (nonSpeechMetrics.reduce((s, m) => s + m.corr, 0) + primaryCorrOnSec) / (nonSpeechMetrics.length + 1);
  const meanFrameMs = frameTimes.reduce((s, v) => s + v, 0) / frameTimes.length;

  const sNoise = 35 * cappedNonSpeechNorm;
  const sFloor = 15 * (Math.min(45, Math.max(0, minNonSpeech.attenDb)) / 45);
  const sCorr = 25 * Math.max(0, Math.min(1, (avgSpeechCorr - 0.80) / 0.20));
  const sSec = 20 * (Math.min(25, Math.max(0, secondaryAttenDb)) / 25);
  const sWhisp = 5 * Math.max(0, 1 - Math.max(0, -whisperDiffDb) / 6);
  const score = sNoise + sFloor + sCorr + sSec + sWhisp;

  const guardFailures = [];
  if (meanFrameMs > 5.0) guardFailures.push(`meanFrameMs=${meanFrameMs.toFixed(2)} > 5.0`);
  if (avgSpeechCorr < 0.93) guardFailures.push(`avgSpeechCorr=${avgSpeechCorr.toFixed(3)} < 0.93`);
  if (whisperDiffDb < -3.5) guardFailures.push(`whisperDiffDb=${whisperDiffDb.toFixed(2)} < -3.5`);
  if (whisperCorr < 0.92) guardFailures.push(`whisperCorr=${whisperCorr.toFixed(3)} < 0.92`);
  if (cleanCorr < 0.97) guardFailures.push(`cleanCorr=${cleanCorr.toFixed(3)} < 0.97`);
  if (Math.abs(cleanGainDb) > 1.5) guardFailures.push(`cleanGainDb=${cleanGainDb.toFixed(2)} outside [-1.5,1.5]`);

  const summary = {
    score: Number(score.toFixed(2)),
    guardsPassed: guardFailures.length === 0,
    guardFailures,
    meanFrameMs: Number(meanFrameMs.toFixed(3)),
    avgNonSpeechAttenDb: Number(avgNonSpeechAtten.toFixed(2)),
    worstClip: { id: minNonSpeech.id, attenDb: Number(minNonSpeech.attenDb.toFixed(2)) },
    avgSpeechCorr: Number(avgSpeechCorr.toFixed(4)),
    secondaryVoiceAttenDb: Number(secondaryAttenDb.toFixed(2)),
    whisperDiffDb: Number(whisperDiffDb.toFixed(2)),
    whisperCorr: Number(whisperCorr.toFixed(4)),
    cleanCorr: Number(cleanCorr.toFixed(4)),
    cleanGainDb: Number(cleanGainDb.toFixed(2)),
    clips: Object.fromEntries(nonSpeechMetrics.map(m => [m.id, { attenDb: Number(m.attenDb.toFixed(1)), corr: Number(m.corr.toFixed(3)) }])),
  };
  console.log(JSON.stringify(summary, null, 2));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
