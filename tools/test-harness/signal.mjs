// WAV and level helpers for the live signal lane. Pure functions, covered by tests/harness.test.mjs.
import fs from 'node:fs';

export function readWav(file, wantRate) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 0, 4) !== 'RIFF') throw new Error(`Not a WAV file: ${file}`);
  let format, data;
  for (let at = 12; at + 8 <= b.length;) {
    const id = b.toString('latin1', at, at + 4), size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') format = { tag: b.readUInt16LE(at + 8), channels: b.readUInt16LE(at + 10), rate: b.readUInt32LE(at + 12), bits: b.readUInt16LE(at + 22) };
    if (id === 'data') data = b.subarray(at + 8, Math.min(b.length, at + 8 + size));
    at += 8 + size + (size & 1);
  }
  if (!format || !data) throw new Error(`Incomplete WAV file: ${file}`);
  const width = format.bits / 8, frames = Math.floor(data.length / (width * format.channels));
  if (![16, 32].includes(format.bits)) throw new Error(`Unsupported WAV depth ${format.bits}: ${file}`);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const at = i * width * format.channels;
    mono[i] = width === 2 ? data.readInt16LE(at) / 32768 : format.tag === 1 ? data.readInt32LE(at) / 2147483648 : data.readFloatLE(at);
  }
  if (format.rate === wantRate) return mono;
  const out = new Float32Array(Math.floor(frames * wantRate / format.rate));
  for (let i = 0; i < out.length; i++) {
    const x = i * format.rate / wantRate, k = Math.floor(x);
    out[i] = mono[k] + (x - k) * ((mono[k + 1] ?? mono[k]) - mono[k]);
  }
  return out;
}

export function writeWav(file, samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  fs.writeFileSync(file, b);
}

export const rms = (x, from = 0, to = x.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / Math.max(1, to - from));
};
const db = v => 20 * Math.log10(Math.max(v, 1e-6));

// Speech with a pause at each end, over looped noise. `pauses` are ranges that hold noise only.
export function mixNoise(speech, noise, { seconds, snrDb, rate = 48000 }) {
  const n = seconds * rate, lead = rate, tail = rate;
  const clean = new Float32Array(n);
  const voice = speech.subarray(0, n - lead - tail);
  const level = 0.12 / rms(voice);
  clean.set(voice.map(v => v * level), lead);
  const scale = 0.12 / 10 ** (snrDb / 20) / rms(noise);
  const mixed = clean.map((v, i) => v + noise[i % noise.length] * scale);
  return { clean, mixed, speech: [lead, lead + voice.length], pauses: [[rate * 0.5, lead - rate * 0.1], [lead + voice.length + rate * 0.3, n - rate * 0.1]].filter(([a, b]) => b > a) };
}

const envelope = (x, step) => Float32Array.from({ length: Math.floor(x.length / step) }, (_, i) => rms(x, i * step, (i + 1) * step));

function correlation(x, y, at, from, to) {
  let xy = 0, xx = 0, yy = 0;
  for (let i = from; i < to; i++) {
    const a = x[i + at] ?? 0, b = y[i];
    xy += a * b; xx += a * a; yy += b * b;
  }
  return { r: xy / Math.sqrt(xx * yy || 1), gain: xy / (yy || 1) };
}

// Aligns a capture with its reference (coarse on 5 ms envelopes, then exact) and measures it.
export function analyse(capture, reference, { mixed, speech: [from, to], pauses }, rate = 48000) {
  const step = rate / 200, a = envelope(capture, step), b = envelope(reference, step);
  let coarse = 0, best = -Infinity;
  for (let lag = 0; lag < a.length; lag++) {
    const { r } = correlation(a, b, lag, 0, b.length);
    if (r > best) { best = r; coarse = lag; }
  }
  let lag = 0, match = { r: -Infinity, gain: 0 };
  for (let at = (coarse - 6) * step; at <= (coarse + 6) * step; at++) {
    const m = correlation(capture, reference, at, from, from + rate);
    if (m.r > match.r) { match = m; lag = at; }
  }
  match = correlation(capture, reference, lag, from, to);
  // Lost or repeated samples shift everything after them: follow the best fit second by second.
  let slip = 0;
  for (let t = from + rate; t + rate <= to; t += rate) {
    let near = { r: -Infinity }, by = 0;
    for (let d = -0.03 * rate; d <= 0.03 * rate; d += 4) {
      const m = correlation(capture, reference, lag + d, t, t + rate);
      if (m.r > near.r) { near = m; by = d; }
    }
    if (near.r > 0.6 && Math.abs(by) > Math.abs(slip)) slip = by;
  }
  let noiseIn = 0, noiseOut = 0;
  for (const [p, q] of pauses) { noiseIn += rms(mixed, p, q) ** 2; noiseOut += rms(capture, p + lag, Math.min(capture.length, q + lag)) ** 2; }
  let gap = 0, run = 0;
  for (let i = Math.floor(from / step); i < Math.floor(to / step); i++) {
    // Quiet reference moments neither count as loss nor end one.
    if ((a[i + Math.round(lag / step)] ?? 0) >= 0.0005) run = 0;
    else if (b[i] > 0.05) run++;
    gap = Math.max(gap, run);
  }
  return { correlation: match.r, gainDb: db(Math.abs(match.gain)), noiseDb: db(Math.sqrt(noiseOut)) - db(Math.sqrt(noiseIn)), gapMs: gap * 5, slipMs: slip / rate * 1000, lag };
}
