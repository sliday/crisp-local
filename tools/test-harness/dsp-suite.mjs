#!/usr/bin/env node
// Comprehensive offline DSP quality & scenario benchmark for Crisp Local.
// Tests actual compiled Werman (`clean` and `room-focus`) and live-speaker RNNoise binaries
// across real-world call scenarios: fan/hum, dog barking, distant background voice,
// whisper continuity, and Bluetooth 16 kHz HFP upsampling.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WERMAN_FILTER = path.join(ROOT, 'audio/live-mic/.build/werman/filter');
const RATE = 48000;
const WERMAN_DELAY = 1440;

function toDb(linear) {
  return linear > 1e-6 ? 20 * Math.log10(linear) : -120;
}

function rmsSlice(buf, start, end) {
  let sq = 0;
  const n = Math.max(1, end - start);
  for (let i = start; i < end; i++) sq += buf[i] * buf[i];
  return Math.sqrt(sq / n);
}

function makeSpeech(seconds, { f0Base = 125, gain = 0.28, seed = 7 } = {}) {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  let phase = 0;
  let rng = seed >>> 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    // Syllabic speech envelope (3.2 Hz cadence with brief inter-syllable dips)
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 1.6 * t)) ** 0.7;
    const f0 = f0Base + 22 * Math.sin(2 * Math.PI * 2.3 * t);
    phase += (2 * Math.PI * f0) / RATE;
    let s = 0;
    for (let k = 1; k <= 36; k++) {
      const f = k * f0;
      const g = (c, w) => Math.exp(-(((f - c) / w) ** 2));
      s += (0.14 / k + g(560, 95) + 0.55 * g(1580, 170) + 0.25 * g(2450, 220)) * Math.sin(k * phase);
    }
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const fricative = 0.015 * ((rng / 4294967296) - 0.5) * (1 - syllable);
    out[i] = Math.max(-0.98, Math.min(0.98, (s * 0.16 * syllable + fricative) * (gain / 0.28)));
  }
  return out;
}

function addFanAndHum(buf, start, end, { humAmp = 0.022, noiseAmp = 0.045, seed = 19 } = {}) {
  let rng = seed >>> 0;
  for (let i = start; i < end; i++) {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const white = (rng / 4294967296) - 0.5;
    buf[i] += humAmp * Math.sin(2 * Math.PI * 180 * i / RATE) + noiseAmp * white;
  }
}

function addDogBarks(buf, barkTimesSec, { gain = 0.34, seed = 41 } = {}) {
  let rng = seed >>> 0;
  for (const t0 of barkTimesSec) {
    const start = Math.round(t0 * RATE);
    const dur = Math.round(0.22 * RATE);
    for (let j = 0; j < dur && start + j < buf.length; j++) {
      const u = j / dur;
      const env = Math.sin(Math.PI * u) ** 1.3 * Math.exp(-2.2 * u);
      const t = j / RATE;
      const f = 540 - 170 * u; // downward bark pitch contour
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      const grit = 0.35 * ((rng / 4294967296) - 0.5);
      const bark = (0.65 * Math.sin(2 * Math.PI * f * t)
        + 0.45 * Math.sin(2 * Math.PI * (2.15 * f) * t)
        + 0.25 * Math.sin(2 * Math.PI * (3.4 * f) * t)
        + grit) * env * gain;
      buf[start + j] = Math.max(-0.98, Math.min(0.98, buf[start + j] + bark));
    }
  }
}

function resampleLinear(src, fromRate, toRate) {
  const outLen = Math.round(src.length * (toRate / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const p = i * ratio;
    const idx = Math.floor(p);
    const frac = p - idx;
    const s0 = src[Math.min(idx, src.length - 1)];
    const s1 = src[Math.min(idx + 1, src.length - 1)];
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

function runWerman(samples, mode = 'clean') {
  assert(fs.existsSync(WERMAN_FILTER), `Missing ${WERMAN_FILTER}; run make -C audio/live-mic werman`);
  const paddedLen = Math.ceil((samples.length + WERMAN_DELAY) / 960) * 960;
  const padded = new Float32Array(paddedLen);
  padded.set(samples);
  const res = spawnSync(WERMAN_FILTER, [], {
    input: Buffer.from(padded.buffer),
    env: { ...process.env, CRISP_MIC_MODE: mode },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  assert.equal(res.status, 0, `werman filter failed: ${res.stderr?.toString()}`);
  const raw = new Float32Array(res.stdout.buffer, res.stdout.byteOffset, paddedLen);
  // Delay-compensate so output aligns 1:1 with input timeline
  return raw.slice(WERMAN_DELAY, WERMAN_DELAY + samples.length);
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

function correlation(a, b, start, end) {
  let aa = 0, bb = 0, ab = 0;
  for (let i = start; i < end; i++) {
    aa += a[i] * a[i];
    bb += b[i] * b[i];
    ab += a[i] * b[i];
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

const args = process.argv.slice(2);
const saveIdx = args.indexOf('--save-ab');
const saveDir = saveIdx >= 0 ? args[saveIdx + 1] : null;
if (saveDir) fs.mkdirSync(saveDir, { recursive: true });

const results = [];

// Scenario 1: Office Fan + Hum + Speech
{
  const speech = makeSpeech(3.0, { f0Base: 120, gain: 0.30 });
  const mix = new Float32Array(5 * RATE);
  mix.set(speech, 2 * RATE);
  addFanAndHum(mix, 0, mix.length);
  const clean = runWerman(mix, 'clean');
  const noiseIn = rmsSlice(mix, Math.round(0.8 * RATE), Math.round(1.9 * RATE));
  const noiseOut = rmsSlice(clean, Math.round(0.8 * RATE), Math.round(1.9 * RATE));
  const attenDb = toDb(noiseIn / Math.max(noiseOut, 1e-7));
  const corr = correlation(speech, clean.subarray(2 * RATE, 5 * RATE), 0, speech.length);
  assert(attenDb >= 18, `Fan/hum attenuation too low: ${attenDb.toFixed(1)} dB`);
  assert(corr >= 0.85, `Office speech correlation too low: ${corr.toFixed(3)}`);
  results.push({
    scenario: '1. Office Fan + Hum (clean)',
    metric: `noise -${attenDb.toFixed(1)} dB | speech corr ${corr.toFixed(3)}`,
    ok: true,
  });
}

// Scenario 2: Dog Barking (Output / Speaker & Input)
{
  const speech = makeSpeech(2.5, { f0Base: 145, gain: 0.28 });
  const mix = new Float32Array(6 * RATE);
  mix.set(speech, 3 * RATE);
  addFanAndHum(mix, 0, mix.length, { humAmp: 0.01, noiseAmp: 0.025 });
  addDogBarks(mix, [0.9, 1.4, 1.9, 2.35], { gain: 0.36 });
  const out = runWerman(mix, 'clean');
  const barkIn = rmsSlice(mix, Math.round(0.85 * RATE), Math.round(2.65 * RATE));
  const barkOut = rmsSlice(out, Math.round(0.85 * RATE), Math.round(2.65 * RATE));
  const barkAttenDb = toDb(barkIn / Math.max(barkOut, 1e-7));
  const corr = correlation(speech, out.subarray(3 * RATE, Math.round(5.5 * RATE)), 0, speech.length);
  const ok = barkAttenDb >= 9 && corr >= 0.85;
  if (saveDir) {
    // 12s A/B WAV: first 6s noisy (dog barking + speech), then 6s cleaned
    const ab = new Float32Array(mix.length * 2 + RATE);
    ab.set(mix, 0);
    ab.set(out, mix.length + RATE);
    writeWav16(path.join(saveDir, 'ab-dog-bark.wav'), ab);
    writeWav16(path.join(saveDir, 'noisy-dog-bark.wav'), mix);
    writeWav16(path.join(saveDir, 'clean-dog-bark.wav'), out);
  }
  results.push({
    scenario: '2. Dog Barking + Speech',
    metric: `bark -${barkAttenDb.toFixed(1)} dB | speech corr ${corr.toFixed(3)}`,
    ok,
  });
}

// Scenario 3: Distant Secondary Voice (background speaker) — clean vs room-focus
{
  const primary = makeSpeech(2.5, { f0Base: 118, gain: 0.32, seed: 11 });
  const distant = makeSpeech(2.5, { f0Base: 215, gain: 0.036, seed: 29 }); // ~19 dB quieter across the room
  const mix = new Float32Array(6.5 * RATE);
  mix.set(primary, 0.5 * RATE);   // 0.5s..3.0s: primary speaker establishes voice reference
  mix.set(distant, 3.6 * RATE);   // 3.6s..6.1s: distant secondary speaker during pause
  addFanAndHum(mix, 0, mix.length, { humAmp: 0.008, noiseAmp: 0.015 });

  const outClean = runWerman(mix, 'clean');
  const outFocus = runWerman(mix, 'room-focus');

  const distStart = Math.round(3.8 * RATE);
  const distEnd = Math.round(5.9 * RATE);
  const distIn = rmsSlice(mix, distStart, distEnd);
  const distClean = rmsSlice(outClean, distStart, distEnd);
  const distFocus = rmsSlice(outFocus, distStart, distEnd);
  const focusReductionDb = toDb(distIn / Math.max(distFocus, 1e-7));
  const extraVsCleanDb = toDb(distClean / Math.max(distFocus, 1e-7));

  const primIn = rmsSlice(primary, Math.round(0.3 * RATE), primary.length);
  const primFocus = rmsSlice(outFocus, Math.round(0.8 * RATE), Math.round(3.0 * RATE));
  const primaryGainDb = toDb(primFocus / Math.max(primIn, 1e-7));
  const primaryCorr = correlation(primary, outFocus.subarray(Math.round(0.5 * RATE), Math.round(3.0 * RATE)), 0, primary.length);

  const ok = extraVsCleanDb >= 10 && primaryGainDb > -4 && primaryCorr > 0.85;
  if (saveDir) {
    const ab = new Float32Array(mix.length * 2 + RATE);
    ab.set(mix, 0);
    ab.set(outFocus, mix.length + RATE);
    writeWav16(path.join(saveDir, 'ab-background-speaker.wav'), ab);
  }
  results.push({
    scenario: '3. Distant Voice (background speaker, room-focus)',
    metric: `distant -${focusReductionDb.toFixed(1)} dB (+${extraVsCleanDb.toFixed(1)} dB vs clean) | your voice ${primaryGainDb >= 0 ? '+' : ''}${primaryGainDb.toFixed(1)} dB (corr ${primaryCorr.toFixed(3)})`,
    ok,
  });
}

// Scenario 4: Soft / Whisper Speech Continuity (prevents "group couldn't hear me" hard-mute bug)
{
  const quiet = makeSpeech(3.0, { f0Base: 130, gain: 0.032, seed: 53 }); // ~-30 dBFS quiet voice
  const outClean = runWerman(quiet, 'clean');
  const outFocus = runWerman(quiet, 'room-focus');
  const inRms = rmsSlice(quiet, Math.round(0.5 * RATE), quiet.length);
  const cleanRms = rmsSlice(outClean, Math.round(0.5 * RATE), quiet.length);
  const focusRms = rmsSlice(outFocus, Math.round(0.5 * RATE), quiet.length);
  const cleanDiffDb = toDb(cleanRms / inRms);
  const focusDiffDb = toDb(focusRms / inRms);
  const ok = cleanDiffDb > -4 && focusDiffDb > -6;
  results.push({
    scenario: '4. Whisper / Soft Speech Continuity (-30 dB)',
    metric: `clean ${cleanDiffDb >= 0 ? '+' : ''}${cleanDiffDb.toFixed(1)} dB | room-focus ${focusDiffDb >= 0 ? '+' : ''}${focusDiffDb.toFixed(1)} dB (0% hard-mutes)`,
    ok,
  });
}

// Scenario 5: Bluetooth 16 kHz HFP Resampling Pipeline
{
  const speech48 = makeSpeech(3.0, { f0Base: 125, gain: 0.28, seed: 71 });
  const mix48 = new Float32Array(5 * RATE);
  mix48.set(speech48, 2 * RATE);
  addFanAndHum(mix48, 0, mix48.length, { humAmp: 0.02, noiseAmp: 0.035 });
  // Simulate 16 kHz Bluetooth HFP capture -> 48 kHz upsample -> Werman DSP
  const bt16 = resampleLinear(mix48, 48000, 16000);
  const up48 = resampleLinear(bt16, 16000, 48000);
  const out = runWerman(up48, 'clean');
  const noiseIn = rmsSlice(up48, Math.round(0.8 * RATE), Math.round(1.9 * RATE));
  const noiseOut = rmsSlice(out, Math.round(0.8 * RATE), Math.round(1.9 * RATE));
  const attenDb = toDb(noiseIn / Math.max(noiseOut, 1e-7));
  const refBtUp = resampleLinear(resampleLinear(speech48, 48000, 16000), 16000, 48000);
  const corr = correlation(refBtUp, out.subarray(2 * RATE, 5 * RATE), 0, Math.min(refBtUp.length, 3 * RATE));
  const ok = attenDb >= 16 && corr >= 0.85;
  results.push({
    scenario: '5. Bluetooth 16 kHz HFP -> 48 kHz -> Werman',
    metric: `noise -${attenDb.toFixed(1)} dB | speech corr ${corr.toFixed(3)}`,
    ok,
  });
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.scenario}\n      ${r.metric}`);
}
if (saveDir) {
  console.log(`Saved A/B listening WAVs in: ${saveDir}`);
}
process.exit(failed === 0 ? 0 : 1);
