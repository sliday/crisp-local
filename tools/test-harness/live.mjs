#!/usr/bin/env node
// Live CoreAudio checks of the shipped engine and app. Never opens a physical microphone or speaker.
//   lifecycle  device loss, app death, bypass, soak: runs on a silent spare virtual device
//   accent     both accent engines and the backup noise engine load, go live, bypass and survive device loss
//   signal     noisy speech -> BlackHole 16ch -> engine -> BlackHole 2ch -> measured
//   fallback   the app's supervisor with an engine that fails, recovers and dies in a call
//   app        the built Crisp.app starts, stays up and stays idle
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readWav, writeWav, mixNoise, analyse, rms } from './signal.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HERE = path.join(ROOT, 'tools/test-harness');
const BUILD = path.join(HERE, '.build');
const CABLE = path.join(BUILD, 'test-cable');
const PROBE = path.join(BUILD, 'audio-probe');
const ENGINE = path.join(BUILD, 'crisp-df-native');
const ASSETS = path.join(ROOT, 'audio/live-df/.cache/native');
const BH2 = 'BlackHole2ch_UID', BH16 = 'BlackHole16ch_UID';
const SPARE = 'us.electronic.juststream.audiodriver_v2_0';
const CALL_UIDS = [BH2, BH16, 'app.crisp-local.blackhole2ch.mic', 'app.crisp-local.blackhole16ch.speaker',
  'app.crisp-local.driver.mic', 'app.crisp-local.driver.speaker'];
const SKIP = 77;

const args = process.argv.slice(2);
const lane = args[0];
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const started = new Set();
let failed = 0;

function check(ok, name, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
}
function skip(reason) {
  console.log(`SKIP  ${lane}: ${reason}`);
  cleanup();
  process.exit(SKIP);
}
function start(cmd, argv, options = {}) {
  const child = spawn(cmd, argv, { stdio: ['pipe', 'pipe', 'pipe'], ...options });
  started.add(child);
  child.text = '';
  child.lines = [];
  child.exited = new Promise(done => child.once('exit', (code, signal) => { child.done = true; started.delete(child); done({ code, signal }); }));
  child.on('error', error => { child.text += error.message; });
  let tail = '';
  const take = data => {
    child.text += data;
    const parts = (tail + data).split('\n');
    tail = parts.pop();
    child.lines.push(...parts);
  };
  child.stdout.on('data', d => take(String(d)));
  child.stderr.on('data', d => take(String(d)));
  child.stdin.on('error', () => {});
  return child;
}
function cleanup() { for (const child of started) child.kill('SIGKILL'); spawnSync(CABLE, ['sweep']); }
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));

async function until(ms, test) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (test()) return true; await sleep(20); }
  return !!test();
}
const metrics = child => child.lines.filter(l => l.startsWith('METRIC ')).map(l => JSON.parse(l.slice(7)));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const users = () => JSON.parse(spawnSync(CABLE, ['users'], { encoding: 'utf8' }).stdout);
const inventory = () => JSON.parse(spawnSync(PROBE, ['inventory'], { encoding: 'utf8', maxBuffer: 1 << 24 }).stdout).devices;

function refuseDuringCall() {
  const now = users();
  const busy = CALL_UIDS.filter(uid => now[uid]);
  if (busy.length) skip(`a call is using ${busy.join(', ')}. Run this again after the call.`);
}
// Builds before this harness treat test audio as a call and would open the real microphone.
function refuseBesideOldApp() {
  const pids = spawnSync('/usr/bin/pgrep', ['-x', 'Crisp'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  for (const pid of pids) {
    const exe = spawnSync('/bin/ps', ['-o', 'comm=', '-p', pid], { encoding: 'utf8' }).stdout.trim();
    if (!exe || !fs.existsSync(exe) || !fs.readFileSync(exe).includes('/tools/test-harness/.build/')) {
      skip(`an older Crisp is running (pid ${pid}, ${exe}) and would open your microphone. Quit it, then run bin/crisp-test --only signal.`);
    }
  }
}
function engine(input, output, extra = []) {
  return start(ENGINE, ['--live', '--in-device', input, '--out-device', output,
    '--lib', path.join(ASSETS, 'libdeepfilter.dylib'), '--model', path.join(ASSETS, 'DeepFilterNet3_onnx.tar.gz'), ...extra]);
}
async function cable(name, uid, sub) {
  const child = start(CABLE, ['hold', name, `app.crisp-local.test.${uid}`, sub]);
  if (!await until(5000, () => child.text.includes('READY'))) throw new Error(`Test cable ${name} failed: ${child.text}`);
  await sleep(300);
  return child;
}
function prepare() {
  const release = process.env.CRISP_TEST_ENGINE ?? path.join(ROOT, 'audio/live-df/native/target/release/crisp-df-native');
  if (!fs.existsSync(release)) throw new Error('Engine missing. Run audio/live-df/native/build.sh');
  if (!fs.existsSync(CABLE) || !fs.existsSync(PROBE)) throw new Error('Probe missing. Run make -C tools/test-harness');
  // A copy under .build/ marks the process as a test for Crisp.app. The bytes are the shipped ones.
  const temp = `${ENGINE}.${process.pid}`;
  fs.copyFileSync(release, temp);
  fs.renameSync(temp, ENGINE);
  spawnSync(CABLE, ['sweep']);
}

// A virtual device nobody listens to: it runs the audio clock and stays silent.
function pickSpare() {
  const spare = inventory().some(d => d.uid === SPARE && d.inChannels && d.outChannels) ? SPARE : BH2;
  refuseDuringCall();
  if (spare === BH2) refuseBesideOldApp();
  if (users()[spare]) skip(`spare device ${spare} is in use`);
  return spare;
}

async function accent() {
  if (!fs.existsSync(path.join(ROOT, 'audio/live-accent/.venv/bin/python'))) skip('accent engines are not installed');
  const spare = pickSpare();
  const output = await cable('Crisp Test Out', 'out', spare);
  const engines = [['cloned voice', ['live-accent/crisp-clone-accent'], ['--preserve-caller-voice']], ['fast accent', ['live-accent/crisp-accent'], ['--preset', 'fast']]];
  if (fs.existsSync(path.join(ROOT, 'audio/live-df/.venv/bin/python'))) engines.push(['backup noise engine', ['live-df/.venv/bin/python', 'live-df/engine.py'], []]);
  await Promise.all(engines.map(async ([name, files, extra], i) => {
    const input = await cable(`Crisp Test In ${i}`, `in${i}`, spare);
    // No microphone access: a stream that macOS moves to another input must stay silent in a test.
    const child = start('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny device-microphone)',
      ...files.map(f => path.join(ROOT, 'audio', f)), '--live', '--in-device', `Crisp Test In ${i}`, '--out-device', 'Crisp Test Out', ...extra], { env: { ...process.env, PYTHONFAULTHANDLER: '1' } });
    const t0 = Date.now();
    const up = await until(170000, () => child.done || metrics(child).length > 3) && !child.done;
    check(up, `${name}: engine goes live`, up ? `${((Date.now() - t0) / 1000).toFixed(1)} s` : child.text.slice(-500));
    if (up) {
      child.kill('SIGUSR1');
      check(await until(3000, () => metrics(child).at(-1)?.bypass === true), `${name}: bypass switches on`);
      child.kill('SIGUSR2');
      const lost = Date.now();
      input.stdin.end();
      const told = await until(12000, () => child.text.includes('Error: Audio device disconnected'));
      check(told, `${name}: stops sending when its device is gone`, told ? `${Date.now() - lost} ms` : 'no message');
      const ended = await until(12000, () => child.done);
      check(ended && (await child.exited).code !== 0, `${name}: input device unplugged, engine exits for a restart`, ended ? `${Date.now() - lost} ms` : 'still running, silent');
      if (!ended) {
        child.kill('SIGABRT');   // PYTHONFAULTHANDLER prints where each thread waits
        await until(3000, () => child.done);
        console.log(child.text.split('\n').filter(l => l && !/^(METRIC|ACCENT|Extension modules)/.test(l)).slice(-40).join('\n'));
      }
    }
    child.kill('SIGKILL');
    input.stdin.end();
    await input.exited;
  }));
  output.stdin.end();
  await output.exited;
}

async function lifecycle() {
  const spare = pickSpare();
  const seconds = Number(option('--soak', '20'));
  let input = await cable('Crisp Test In', 'in', spare);
  let output = await cable('Crisp Test Out', 'out', spare);
  const live = child => until(8000, () => metrics(child).length > 3);

  const e = engine('Crisp Test In', 'Crisp Test Out');
  const t0 = Date.now();
  check(await live(e), 'engine goes live', `${Date.now() - t0} ms`);
  if (e.done) { console.log(e.text); return; }
  e.kill('SIGUSR1');
  check(await until(500, () => metrics(e).at(-1)?.bypass === true), 'bypass switches on within 0.5 s');
  e.kill('SIGUSR2');
  check(await until(500, () => metrics(e).at(-1)?.bypass === false), 'bypass switches off within 0.5 s');

  const rss = () => Number(spawnSync('/bin/ps', ['-o', 'rss=', '-p', String(e.pid)], { encoding: 'utf8' }).stdout);
  const status = () => {
    const line = e.lines.filter(l => l.startsWith('DF3 live')).at(-1) ?? '';
    return { ms: Number(/([\d.]+) ms\/10ms/.exec(line)?.[1]), over: Number(/in_over=(\d+)/.exec(line)?.[1]), under: Number(/out_under=(\d+)/.exec(line)?.[1]) };
  };
  await sleep(3000);
  const first = status(), memory = rss(), count = metrics(e).length, seen = e.lines.length, began = Date.now();
  await sleep(seconds * 1000);
  const last = status(), rate = (metrics(e).length - count) / ((Date.now() - began) / 1000);
  check(!e.done && rate > 15, `${seconds} s soak keeps reporting`, `${rate.toFixed(1)} reports/s`);
  check(last.ms < 4, 'processing stays under 4 ms per 10 ms frame', `${last.ms} ms`);
  const worst = e.lines.slice(seen).map(l => Number(/\bmax=([\d.]+)/.exec(l)?.[1])).filter(n => n > 0);
  check(worst.length > 0 && Math.max(...worst) < 10, 'the slowest frame stays under its 10 ms', worst.length ? `${Math.max(...worst)} ms` : 'not reported');
  const drops = (last.over - first.over) + (last.under - first.under);
  check(drops <= Math.ceil(seconds / 10), 'no steady dropouts', `${drops} in ${seconds} s`);
  check(rss() - memory < 20000, 'memory stays flat', `${rss() - memory} KB growth`);
  const stop = Date.now();
  e.kill('SIGTERM');
  check(await until(1000, () => e.done), 'engine stops on request', `${Date.now() - stop} ms`);

  for (const [name, side] of [['input', () => input], ['output', () => output]]) {
    const child = engine('Crisp Test In', 'Crisp Test Out');
    if (!await live(child)) { check(false, `${name} loss: engine started`, child.text.slice(-300)); child.kill('SIGKILL'); continue; }
    const lost = Date.now();
    side().stdin.end();
    const ended = await until(4000, () => child.done);
    const { code } = ended ? await child.exited : {};
    check(ended && code !== 0, `${name} device unplugged: engine exits for a restart`, ended ? `${Date.now() - lost} ms, code ${code}` : 'still running, silent');
    child.kill('SIGKILL');
    if (name === 'input') input = await cable('Crisp Test In', 'in', spare);
    else output = await cable('Crisp Test Out', 'out', spare);
  }

  const parent = start('/bin/bash', ['-c', '"$@" & echo "PID $!"; wait', 'parent', ENGINE, '--live', '--in-device', 'Crisp Test In',
    '--out-device', 'Crisp Test Out', '--lib', path.join(ASSETS, 'libdeepfilter.dylib'), '--model', path.join(ASSETS, 'DeepFilterNet3_onnx.tar.gz')]);
  const up = await until(8000, () => metrics(parent).length > 3);
  const pid = Number(/PID (\d+)/.exec(parent.text)?.[1]);
  const wasAlive = up && pid > 0 && alive(pid);
  parent.kill('SIGKILL');
  const gone = await until(2500, () => !alive(pid));
  check(wasAlive && gone, 'app killed: engine closes the microphone by itself');
  if (!gone && pid > 0) process.kill(pid, 'SIGKILL');
  input.stdin.end();
  output.stdin.end();
  await Promise.all([input.exited, output.exited]);
}

async function signal() {
  const have = new Set(inventory().map(d => d.uid));
  if (!have.has(BH2) || !have.has(BH16)) skip('needs BlackHole 2ch and 16ch');
  refuseDuringCall();
  refuseBesideOldApp();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-live-'));
  const input = await cable('Crisp Test In', 'in', BH16);
  try {
    const speech = readWav(path.join(ROOT, 'audio/live-accent/references/neutral-en-us.wav'), 48000);
    const noise = readWav(path.join(HERE, 'noise-pack/fan-vacuum.wav'), 48000);
    const scene = mixNoise(speech, noise, { seconds: 7, snrDb: 8 });
    const { mixed, clean } = scene;
    const source = path.join(dir, 'in.wav');
    writeWav(source, mixed, 48000);
    for (const [name, device, flags] of [
      ['speaker', 'BlackHole 16ch', ['--no-focus', '--no-agc']],
      ['microphone', 'Crisp Test In', ['--no-agc']],
      ['bypass', 'BlackHole 16ch', ['--bypass']],
    ]) {
      const child = engine(device, 'BlackHole 2ch', flags);
      if (!await until(8000, () => metrics(child).length > 3)) { check(false, `${name}: engine started`, child.text.slice(-300)); continue; }
      const file = path.join(dir, `${name}.wav`);
      const capture = start(PROBE, ['live-capture', '--in-uid', BH2, '--seconds', '9', '--wav', file]);
      await sleep(400);
      const play = start(PROBE, ['play-wav', '--out-uid', BH16, '--wav', source]);
      await Promise.all([capture.exited, play.exited]);
      child.kill('SIGTERM');
      await child.exited;
      if (!fs.existsSync(file)) { check(false, `${name}: capture`, capture.text.slice(-300)); continue; }
      const drops = /in_over=\d+ out_under=\d+/.exec(child.lines.filter(l => l.startsWith('DF3 live')).at(-1) ?? '')?.[0] ?? 'unknown', pauses = child.lines.filter(l => l.startsWith('Standstill')).map(l => /\d+ ms/.exec(l)?.[0]);
      const got = analyse(readWav(file, 48000), name === 'bypass' ? mixed : clean, scene);
      const detail = `speech match ${got.correlation.toFixed(3)}, level ${got.gainDb.toFixed(1)} dB, noise ${got.noiseDb.toFixed(1)} dB, longest gap ${got.gapMs} ms, time slip ${got.slipMs.toFixed(1)} ms, engine drops ${drops}${pauses.length ? `, engine paused ${pauses.join(', ')}` : ''}`;
      if (name === 'bypass') check(got.correlation > 0.97 && Math.abs(got.gainDb) < 1.5 && got.gapMs <= 10, 'bypass passes sound unchanged', detail);
      else check(got.correlation > 0.85 && Math.abs(got.gainDb) < 4 && got.noiseDb < -15 && got.gapMs <= 50, `${name}: clean speech reaches the other end`, detail);
    }
  } finally {
    input.stdin.end();
    await input.exited;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The engine fails at first, then works, then dies in the middle of the call.
async function fallback() {
  const have = new Set(inventory().map(d => d.uid));
  if (!have.has(BH2) || !have.has(BH16)) skip('needs BlackHole 2ch and 16ch');
  refuseDuringCall();
  refuseBesideOldApp();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-live-'));
  try {
    const seconds = 26, rate = 48000;
    const noise = readWav(path.join(HERE, 'noise-pack/fan-vacuum.wav'), rate);
    const level = 0.1 / rms(noise);
    const source = path.join(dir, 'in.wav'), file = path.join(dir, 'out.wav'), works = path.join(dir, 'works'), pidFile = path.join(dir, 'pid');
    writeWav(source, Float32Array.from({ length: seconds * rate }, (_, i) => noise[i % noise.length] * level), rate);
    const script = path.join(dir, 'engine');
    fs.writeFileSync(script, `#!/bin/bash\n[ -f '${works}' ] || exit 1\necho $$ > '${pidFile}'\nexec '${ENGINE}' "$@"\n`, { mode: 0o700 });
    const capture = start(PROBE, ['live-capture', '--in-uid', BH2, '--seconds', String(seconds), '--wav', file]);
    const play = start(PROBE, ['play-wav', '--out-uid', BH16, '--wav', source]);
    await sleep(1000);
    // The engine keeps a tenth of the noise, so only a real hole in the sound is silent.
    const bridge = start(path.join(BUILD, 'call-bridge'), ['mic', script, 'BlackHole 16ch', BH16, 'BlackHole 2ch', BH2, String(seconds - 2),
      '--no-focus', '--no-agc', '--atten-lim', '20', '--lib', path.join(ASSETS, 'libdeepfilter.dylib'), '--model', path.join(ASSETS, 'DeepFilterNet3_onnx.tar.gz')]);
    const shows = text => bridge.lines.some(l => l.startsWith('STATE') && l.includes(text));
    const fell = await until(4000, () => shows('Not cleaned'));
    await sleep(2000);
    fs.writeFileSync(works, '');
    const recovered = await until(8000, () => shows('Active'));
    await sleep(10500); // long enough to count as a healthy engine
    const died = recovered && fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
    if (died) process.kill(died, 'SIGKILL');
    await Promise.all([capture.exited, play.exited]);
    if (!bridge.done) bridge.kill('SIGTERM');
    await bridge.exited;
    check(fell && recovered, 'the app reports the problem and the recovery', bridge.lines.filter(l => l.startsWith('STATE')).map(l => l.slice(6)).join(' | '));
    if (!fs.existsSync(file)) return check(false, 'capture', capture.text.slice(-300));
    const step = rate / 100, sound = readWav(file, rate), blocks = Math.floor(sound.length / step);
    const levels = Array.from({ length: blocks }, (_, i) => rms(sound, i * step, (i + 1) * step));
    const first = levels.findIndex(v => v > 1e-4), last = levels.findLastIndex(v => v > 1e-4);
    const holes = [];
    for (let i = first, from = -1; i <= last; i++) {
      if (levels[i] <= 1e-4) { if (from < 0) from = i; } else if (from >= 0) { holes.push([from, i - from]); from = -1; }
    }
    const longest = holes.reduce((a, b) => b[1] > a[1] ? b : a, [0, 0]);
    const dB = i => 20 * Math.log10(rms(levels, i, i + 100));
    check(first >= 0 && first < 250, 'a broken engine does not silence the call', `sound after ${(first / 100 - 1).toFixed(1)} s`);
    check(longest[1] <= 100, 'an engine that dies in a call is replaced fast', `longest silence ${longest[1] * 10} ms, ${holes.length} in total: ${holes.map(h => `${h[1] * 10} ms at ${(h[0] / 100).toFixed(1)} s`).join(', ')}`);
    const cpu = Number(/^CPU ([\d.]+)/m.exec(bridge.text)?.[1]);
    check(cpu < 3, 'the app needs little CPU in a call', `${cpu}% of one core for one side, panel closed`);
    check(dB(first + 50) - dB(first + 1000) > 10, 'the sound is cleaned again after the recovery', `${dB(first + 50).toFixed(0)} dB before, ${dB(first + 1000).toFixed(0)} dB after`);

    // The speaker side takes the cable as its source, so it has its own way to pass sound through.
    fs.rmSync(works);
    const heard = path.join(dir, 'speaker.wav');
    const listen = start(PROBE, ['live-capture', '--in-uid', BH2, '--seconds', '5', '--wav', heard]);
    const caller = start(PROBE, ['play-wav', '--out-uid', BH16, '--wav', source]);
    const speaker = start(path.join(BUILD, 'call-bridge'), ['speaker', script, 'BlackHole 16ch', BH16, 'BlackHole 2ch', BH2, '5']);
    await listen.exited;
    caller.kill('SIGTERM');
    await Promise.all([caller.exited, speaker.exited]);
    const tail = fs.existsSync(heard) ? readWav(heard, rate).subarray(rate * 3) : new Float32Array(1);
    check(rms(tail) > 0.05, 'you still hear callers when the speaker engine is broken', `level ${(20 * Math.log10(rms(tail) || 1e-6)).toFixed(0)} dB, sent -20 dB`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function app() {
  const exe = path.join(ROOT, 'apps/CrispMenuBar/.build/test/Crisp.app/Contents/MacOS/Crisp');
  if (!fs.existsSync(exe)) throw new Error('Test app missing. bin/crisp-test builds it first.');
  refuseDuringCall();
  const have = new Set(inventory().map(d => d.uid));
  // Without these the app would create the devices and leave them behind.
  if (!have.has('app.crisp-local.driver.mic') && !(have.has(CALL_UIDS[2]) && have.has(CALL_UIDS[3]))) skip('Crisp devices are not set up yet; start Crisp once');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-home-'));
  try {
    const child = start(exe, [], { env: { ...process.env, CFFIXED_USER_HOME: home } });
    await sleep(6000);
    check(!child.done, 'Crisp.app starts and stays up', child.done ? child.text.slice(-300) : '6 s');
    if (child.done) return;
    const helpers = spawnSync('/usr/bin/pgrep', ['-P', String(child.pid)], { encoding: 'utf8' }).stdout.trim();
    check(!helpers, 'no microphone or helper is opened without a call', helpers);
    const seconds = () => {
      const t = spawnSync('/bin/ps', ['-o', 'time=', '-p', String(child.pid)], { encoding: 'utf8' }).stdout.trim().split(':').map(Number);
      return t.reduce((sum, v) => sum * 60 + v, 0);
    };
    const before = seconds();
    await sleep(5000);
    const cpu = (seconds() - before) / 5 * 100;
    check(cpu < 10, 'idle app stays under 10% CPU', `${cpu.toFixed(1)}%`);
    child.kill('SIGKILL'); // A normal quit removes the shared Crisp devices that the daily app uses.
    await child.exited;
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

const lanes = { lifecycle, accent, signal, fallback, app };
if (!lanes[lane]) { console.error('Usage: live.mjs lifecycle [--soak SECONDS] | accent | signal | fallback | app'); process.exit(64); }
try {
  prepare();
  await lanes[lane]();
} catch (error) { check(false, lane, error.stack); }
process.exit(failed ? 1 : 0);
