#!/usr/bin/env node
// Crisp Local — End-to-End Live Audio Verification Harness
// Modes:
//   bin/crisp-test-audio [--all]           Inventory + DSP quality suite + real CoreAudio virtual bus loopback + unit tests
//   bin/crisp-test-audio --mic-self-test   5-second LIVE mic -> Crisp Microphone -> headset playback test
//   bin/crisp-test-audio --speaker-ab      Generate & play Before/After (Dog Barking + Fan) A/B listening test
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROBE = path.join(ROOT, 'tools/test-harness/.build/audio-probe');
const LIVE_MIC = path.join(ROOT, 'audio/live-mic/live-mic');
const MIC_ALIAS = path.join(ROOT, 'audio/live-mic/.build/crisp-mic-alias');
const SPEAKER_ALIAS = path.join(ROOT, 'audio/live-speaker/speaker-alias');
const DSP_SUITE = path.join(ROOT, 'tools/test-harness/dsp-suite.mjs');
const REAL_NOISE_BENCH = path.join(ROOT, 'tools/test-harness/real-noise-bench.mjs');
const DF_BIN = path.join(ROOT, 'audio/live-df/crisp-df');
const ACCENT_BIN = path.join(ROOT, 'audio/live-accent/crisp-accent');

const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};

if (flag('--help') || flag('-h')) {
  console.log(`Crisp Local Audio Test Harness

Usage:
  bin/crisp-test-audio                    Run full automated verification (inventory, DSP suite, real CoreAudio bus loopback, unit tests)
  bin/crisp-test-audio --mic-self-test    Record 5s from your real mic through Crisp Microphone and play back what Meet hears
     [--mic auto|UID] [--mode clean|room-focus] [--seconds 5]
  bin/crisp-test-audio --real-noise       Benchmark Werman & DeepFilterNet3 on 8 real CC0/Public-Domain clips (dog bark, keyboard, siren, chatter)
     [--save-ab <dir>] [--speech <wav>]
  bin/crisp-test-audio --speaker-ab       Play Before vs After (dog barking + fan) denoiser A/B through your headphones
     [--output auto|UID]
  bin/crisp-test-audio --accent-ab        Benchmark & play Before vs After live English accent conversion (Seed-VC MPS)
     [--preset fast|v2-accent|clarity] [--lora <path>] [--output auto|UID] [--no-play]
`);
  process.exit(0);
}

function run(cmd, args, { allowFail = false, inherit = false } = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe',
  });
  if (res.error) throw res.error;
  if (!allowFail && res.status !== 0) {
    const msg = [res.stderr?.trim(), res.stdout?.trim()].filter(Boolean).join('\n');
    throw new Error(`${cmd} ${args.join(' ')} failed (${res.status}):\n${msg}`);
  }
  return res;
}

function ensureBuilt() {
  if (!fs.existsSync(PROBE)) run('make', ['-s', '-C', 'tools/test-harness', 'all']);
  if (!fs.existsSync(MIC_ALIAS)) run('make', ['-s', '-C', 'audio/live-mic', '.build/crisp-mic-alias']);
  if (!fs.existsSync(path.join(ROOT, 'audio/live-mic/.build/werman/live-mic'))) {
    run('make', ['-s', '-C', 'audio/live-mic', 'werman']);
  }
}

function getInventory() {
  const res = run(PROBE, ['inventory']);
  return JSON.parse(res.stdout);
}

function resolveOutputUid(inv, requested) {
  if (requested && requested !== 'auto') return requested;
  const def = inv.devices.find(d => d.defaultOutput && d.outChannels > 0 && d.transport !== 'virtual' && d.transport !== 'aggregate');
  if (def) return def.uid;
  const phys = inv.devices.find(d => d.outChannels > 0 && ['bluetooth', 'bluetooth-le', 'built-in', 'usb'].includes(d.transport));
  return phys?.uid || null;
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function runMicSelfTest() {
  ensureBuilt();
  const inv = getInventory();
  if (!inv.hasBlackHole2ch) {
    console.error('FAIL: BlackHole 2ch is not installed. Run: brew install --cask blackhole-2ch && reboot');
    process.exit(1);
  }
  const mic = opt('--mic', 'auto');
  const mode = opt('--mode', 'clean');
  const seconds = Number(opt('--seconds', '5'));
  const outUid = resolveOutputUid(inv, opt('--output', 'auto'));
  const hadAlias = inv.hasCrispMicAlias;
  const tmpWav = path.join(os.tmpdir(), `crisp-mic-selftest-${process.pid}.wav`);

  console.log(`\n=== Crisp Microphone Live Self-Test (${seconds}s, mode=${mode}, mic=${mic}) ===`);
  run(MIC_ALIAS, ['ensure']);
  const helper = spawn(LIVE_MIC, ['--backend', 'werman', 'run', '--mic', mic, '--sink', 'BlackHole2ch_UID', '--mode', mode, '--consent'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let helperErr = '';
  helper.stderr.on('data', d => { helperErr += d.toString(); });

  try {
    await sleep(700);
    if (helper.exitCode !== null) {
      throw new Error(`live-mic exited early (${helper.exitCode}):\n${helperErr}`);
    }
    console.log('SPEAK NOW for ' + seconds + ' seconds (testing the EXACT Crisp Microphone signal Meet receives)...');
    const cap = run(PROBE, ['live-capture', '--in-uid', 'app.crisp-local.blackhole2ch.mic', '--seconds', String(seconds), '--wav', tmpWav]);
    const stats = JSON.parse(cap.stdout);
    console.log('\nMeasured on Crisp Microphone (what Google Meet receives):');
    console.log(`  Peak level       : ${stats.peakDb} dBFS`);
    console.log(`  Active speech P90: ${stats.activeSpeechP90Db} dBFS`);
    console.log(`  Noise floor P10  : ${stats.noiseFloorP10Db} dBFS`);
    console.log(`  Active windows   : ${stats.activeWindows}/${stats.totalWindows} (digital-zero windows: ${stats.digitalZeroWindows})`);

    if (stats.peakDb > -35) {
      console.log('PASS: Strong, live speech reached Crisp Microphone!');
    } else {
      console.log('WARN: Signal on Crisp Microphone was very quiet (peak ' + stats.peakDb + ' dBFS). Check mic mute or permission.');
    }

    helper.kill('SIGTERM');
    await sleep(300);
    if (!hadAlias) run(MIC_ALIAS, ['remove'], { allowFail: true });

    if (outUid && fs.existsSync(tmpWav)) {
      const outDev = inv.devices.find(d => d.uid === outUid);
      console.log(`\nPlaying back what Meet heard on "${outDev?.name || outUid}"...`);
      run(PROBE, ['play-wav', '--out-uid', outUid, '--wav', tmpWav]);
      console.log('Playback finished.');
    }
  } finally {
    if (helper.exitCode === null) helper.kill('SIGTERM');
    if (!hadAlias) run(MIC_ALIAS, ['remove'], { allowFail: true });
    try { fs.unlinkSync(tmpWav); } catch {}
  }
}

async function runSpeakerAB() {
  ensureBuilt();
  const inv = getInventory();
  const outUid = resolveOutputUid(inv, opt('--output', 'auto'));
  if (!outUid) {
    console.error('FAIL: No physical output device found.');
    process.exit(1);
  }
  const outDev = inv.devices.find(d => d.uid === outUid);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-ab-'));
  try {
    console.log('\nGenerating Dog Barking + Fan A/B clip through real Werman DSP...');
    run(process.execPath, [DSP_SUITE, '--save-ab', tmpDir], { inherit: true });
    console.log(`\nPlaying on "${outDev?.name || outUid}":\n  1) First 6 seconds = RAW noisy call (dog barking + fan + speech)\n  2) 1 second silence\n  3) Next 6 seconds  = CRISP denoised output`);
    run(PROBE, ['play-wav', '--out-uid', outUid, '--wav', path.join(tmpDir, 'ab-dog-bark.wav')]);
    console.log('A/B playback finished.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runAll() {
  ensureBuilt();
  let failed = 0;

  console.log('\n[1/5] CoreAudio Device & Driver Inventory');
  const inv = getInventory();
  const defIn = inv.devices.find(d => d.defaultInput);
  const defOut = inv.devices.find(d => d.defaultOutput);
  const physIns = inv.devices.filter(d => d.inChannels > 0 && !['virtual', 'aggregate'].includes(d.transport));
  const physOuts = inv.devices.filter(d => d.outChannels > 0 && !['virtual', 'aggregate'].includes(d.transport));
  console.log(`  macOS default input : ${defIn ? `${defIn.name} (${defIn.inRate} Hz, ${defIn.transport})` : 'none'}`);
  console.log(`  macOS default output: ${defOut ? `${defOut.name} (${defOut.outRate} Hz, ${defOut.transport})` : 'none'}`);
  console.log(`  Physical mics       : ${physIns.map(d => `${d.name} [${d.inRate} Hz]`).join(', ') || 'none'}`);
  console.log(`  Physical outputs    : ${physOuts.map(d => `${d.name} [${d.outRate} Hz]`).join(', ') || 'none'}`);
  console.log(`  BlackHole 2ch (Mic) : ${inv.hasBlackHole2ch ? 'INSTALLED' : 'MISSING (brew install --cask blackhole-2ch && reboot)'}`);
  console.log(`  BlackHole 16ch (Spk): ${inv.hasBlackHole16ch ? 'INSTALLED' : 'MISSING (brew install --cask blackhole-16ch && reboot)'}`);

  console.log('\n[2/5] Offline DSP Quality Suite (Synthetic Scenarios + Whisper + Bluetooth 16 kHz)');
  const dsp = run(process.execPath, [DSP_SUITE], { allowFail: true });
  process.stdout.write(dsp.stdout || '');
  if (dsp.status !== 0) {
    process.stderr.write(dsp.stderr || '');
    failed++;
  }

  console.log('\n[3/5] Real Public-Domain Noise Pack (ESC-50 + Archive.org: Werman vs DeepFilterNet3)');
  const refSpeech = path.join(ROOT, 'audio/live-accent/references/neutral-en-us.wav');
  const realArgs = [REAL_NOISE_BENCH];
  if (fs.existsSync(refSpeech)) realArgs.push('--speech', refSpeech);
  const realBench = run(process.execPath, realArgs, { allowFail: true });
  process.stdout.write(realBench.stdout || '');
  if (realBench.status !== 0) {
    process.stderr.write(realBench.stderr || '');
    failed++;
  }

  console.log('\n[4/5] Real CoreAudio Virtual Bus Loopback Verification');
  if (!inv.hasBlackHole2ch) {
    console.log('SKIP  Crisp Microphone bus loopback (BlackHole 2ch missing)');
  } else {
    const hadMicAlias = inv.hasCrispMicAlias;
    try {
      run(MIC_ALIAS, ['ensure']);
      await sleep(250);
      const argsLoop = [
        'bus-loopback',
        '--out-uid', 'BlackHole2ch_UID',
        '--in-uid', 'app.crisp-local.blackhole2ch.mic',
        '--seconds', '1.0',
        '--freq', '440',
      ];
      if (inv.hasBlackHole16ch) argsLoop.push('--crosstalk-uid', 'BlackHole16ch_UID');
      const loop = run(PROBE, argsLoop, { allowFail: true });
      const data = JSON.parse(loop.stdout || '{}');
      if (loop.status === 0 && data.ok) {
        const xt = data.crosstalkZero !== undefined ? ` | 16ch crosstalk=${data.crosstalkPeakDb} dB (ZERO)` : '';
        console.log(`PASS  BlackHole 2ch -> Crisp Microphone HAL loopback: peak ${data.capturedPeakDb} dB, corr ${data.correlation}, lag ${data.latencyMs} ms${xt}`);
      } else {
        console.log(`FAIL  BlackHole 2ch -> Crisp Microphone loopback: ${loop.stdout}`);
        failed++;
      }
    } finally {
      if (!hadMicAlias) run(MIC_ALIAS, ['remove'], { allowFail: true });
    }
  }

  if (!inv.hasBlackHole16ch) {
    console.log('SKIP  Crisp Speaker bus loopback + zero-crosstalk proof (install BlackHole 16ch first: brew install --cask blackhole-16ch && reboot)');
  } else {
    const hadSpkAlias = inv.hasCrispSpeakerAlias;
    try {
      run(SPEAKER_ALIAS, ['ensure']);
      await sleep(250);
      const argsLoop = [
        'bus-loopback',
        '--out-uid', 'app.crisp-local.blackhole16ch.speaker',
        '--in-uid', 'BlackHole16ch_UID',
        '--seconds', '1.0',
        '--freq', '660',
      ];
      if (inv.hasBlackHole2ch) argsLoop.push('--crosstalk-uid', 'BlackHole2ch_UID');
      const loop = run(PROBE, argsLoop, { allowFail: true });
      const data = JSON.parse(loop.stdout || '{}');
      if (loop.status === 0 && data.ok) {
        const xt = data.crosstalkZero !== undefined ? ` | 2ch mic crosstalk=${data.crosstalkPeakDb} dB (ZERO)` : '';
        console.log(`PASS  Crisp Speaker -> BlackHole 16ch HAL loopback: peak ${data.capturedPeakDb} dB, corr ${data.correlation}, lag ${data.latencyMs} ms${xt}`);
      } else {
        console.log(`FAIL  Crisp Speaker -> BlackHole 16ch loopback: ${loop.stdout}`);
        failed++;
      }
    } finally {
      if (!hadSpkAlias) run(SPEAKER_ALIAS, ['remove'], { allowFail: true });
    }
  }

  console.log('\n[5/5] Native Route, DeepFilterNet3 & Chooser Unit Suites');
  const suites = [
    ['live-mic classic', 'make', ['-s', '-C', 'audio/live-mic', 'test']],
    ['live-mic werman', 'make', ['-s', '-C', 'audio/live-mic', 'test-werman']],
    ['live-speaker', 'make', ['-s', '-C', 'audio/live-speaker', 'test']],
    ['Crisp Audio Setup', '/usr/bin/ruby', ['audio/setup/test.rb']],
  ];
  if (fs.existsSync(DF_BIN)) {
    suites.push(['DeepFilterNet3 48k', DF_BIN, ['--check']]);
  }
  for (const [label, cmd, argsSuite] of suites) {
    const r = run(cmd, argsSuite, { allowFail: true });
    if (r.status === 0) {
      console.log(`PASS  ${label}`);
    } else {
      console.log(`FAIL  ${label}:\n${r.stderr || r.stdout}`);
      failed++;
    }
  }

  console.log('\n' + (failed === 0 ? 'ALL CHECKS PASSED.' : `${failed} CHECK(S) FAILED.`));
  process.exit(failed === 0 ? 0 : 1);
}

async function runAccentAB() {
  ensureBuilt();
  if (!fs.existsSync(path.join(ROOT, 'audio/live-accent/.venv/bin/python'))) {
    console.error('FAIL: Live accent engine not set up. Run: audio/live-accent/setup.sh');
    process.exit(1);
  }
  const preset = opt('--preset', 'fast');
  const lora = opt('--lora', null);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-accent-ab-'));
  try {
    const aiff = path.join(tmpDir, 'in.aiff');
    const inWav = path.join(tmpDir, 'in.wav');
    const outWav = path.join(tmpDir, 'out.wav');
    run('/usr/bin/say', ['-v', 'Rishi', '-r', '175', 'Hello team, thanks for joining the call today. Let us go through the quarterly deployment schedule and confirm the database migration timeline before Friday.', '-o', aiff]);
    run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', aiff, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', inWav]);
    console.log(`\nRunning Crisp Live Accent streaming benchmark (${preset}, Apple Silicon MPS)...`);
    const accentArgs = ['--preset', preset, '--benchmark', '--input', inWav, '--output', outWav];
    if (lora) accentArgs.push('--lora', lora);
    const res = run(ACCENT_BIN, accentArgs);
    const stats = JSON.parse(res.stdout);
    console.log(JSON.stringify(stats, null, 2));
    if (!flag('--no-play')) {
      const inv = getInventory();
      const outUid = resolveOutputUid(inv, opt('--output', 'auto'));
      if (outUid) {
        const outDev = inv.devices.find(d => d.uid === outUid);
        console.log(`\nPlaying on "${outDev?.name || outUid}":\n  1) Original accented English (Rishi en_IN)...`);
        run(PROBE, ['play-wav', '--out-uid', outUid, '--wav', inWav]);
        await sleep(600);
        console.log(`  2) Crisp Live Accent-Improved (${preset}, ~${stats.estimatedEndToEndLatencyMs} ms streaming latency)...`);
        run(PROBE, ['play-wav', '--out-uid', outUid, '--wav', outWav]);
        console.log('Accent A/B playback finished.');
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (flag('--mic-self-test')) {
  await runMicSelfTest();
} else if (flag('--real-noise')) {
  const passArgs = [REAL_NOISE_BENCH];
  const saveDir = opt('--save-ab', null);
  const speech = opt('--speech', null);
  if (saveDir) passArgs.push('--save-ab', saveDir);
  if (speech) passArgs.push('--speech', speech);
  else if (fs.existsSync(path.join(ROOT, 'audio/live-accent/references/neutral-en-us.wav'))) {
    passArgs.push('--speech', path.join(ROOT, 'audio/live-accent/references/neutral-en-us.wav'));
  }
  run(process.execPath, passArgs, { inherit: true });
} else if (flag('--speaker-ab')) {
  await runSpeakerAB();
} else if (flag('--accent-ab')) {
  await runAccentAB();
} else {
  await runAll();
}
