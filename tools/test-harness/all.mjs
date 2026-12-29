#!/usr/bin/env node
// One command for every automated check. Independent jobs run in parallel; live audio lanes run alone at the end.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runJobs, summarise, selectJobs, failedNames, slower, listing, leftovers, slowestFrame, frameWarning, expected } from './runner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
process.chdir(ROOT);
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const files = (dir, end) => fs.readdirSync(dir).filter(f => f.endsWith(end)).sort().map(f => path.join(dir, f));
const node = process.execPath;
const python = lane => `audio/live-${lane}/.venv/bin/python`;
const testApp = 'apps/CrispMenuBar/.build/test/Crisp.app';
const version = ['git describe --always --dirty=+', 'swiftc --version'].map(c => spawnSync('/bin/sh', ['-c', c], { encoding: 'utf8' }).stdout).join();

if (flag('--help') || flag('-h')) {
  console.log(`Usage: bin/crisp-test [options]
  (none)            every check, about 3 minutes
  --quick           skip noise benchmarks and live audio lanes
  --only A,B        only the named jobs (see --list); a skip counts as a failure
  --failed          only what failed in the last run
  --soak SECONDS    length of the live soak (default 20)
  --strict          a skipped job counts as a failure
  --fresh           build the test programs again even if no source changed
  --list            show job names

Exit code 0: all passed. 1: a check failed. Report: artifacts/test-report.json, logs beside it.
No physical microphone or speaker is opened. Live lanes refuse to run during a call.`);
  process.exit(0);
}

const jobs = [
  { name: 'build-tools', stage: 0, cmd: ['make', '-s', '-C', 'tools/test-harness', 'all'] },
  { name: 'build-engine', stage: 0, cmd: ['audio/live-df/native/build.sh'], timeout: 300 },
  { name: 'build-mic', stage: 0, cmd: ['make', '-s', '-C', 'audio/live-mic', 'all', 'werman', '.build/crisp-mic-alias'] },
  { name: 'build-speaker', stage: 0, cmd: ['make', '-s', '-C', 'audio/live-speaker', 'all'] },
  { name: 'build-app', stage: 0, cmd: ['apps/CrispMenuBar/build.sh'], env: { CRISP_APP_OUT: path.join(ROOT, testApp) }, timeout: 300,
    version, output: testApp, inputs: ['Sources', 'Icon', 'build.sh'].map(f => `apps/CrispMenuBar/${f}`) },

  { name: 'noise-real', stage: 1, slow: true, cmd: [node, 'tools/test-harness/real-noise-bench.mjs', '--speech', 'audio/live-accent/references/neutral-en-us.wav'] },
  { name: 'noise-synthetic', stage: 1, slow: true, cmd: [node, 'tools/test-harness/dsp-suite.mjs'] },
  { name: 'js', stage: 1, cmd: [node, '--test', ...files('extension/tests', '.test.mjs'), ...files('tests', '.test.mjs'), 'tests/browser/broker.test.mjs', 'review/test.mjs'] },
  { name: 'speakers', stage: 1, cmd: [node, 'speakers/test-speakers.mjs'] },
  { name: 'receiver', stage: 1, cmd: [node, 'extension/tests/helper.integration.mjs'] },
  { name: 'cleanup', stage: 1, cmd: [node, 'audio/cleanup/test.mjs'] },
  { name: 'setup', stage: 1, cmd: ['/usr/bin/ruby', 'audio/setup/test.rb'] },
  { name: 'driver', stage: 1, cmd: ['make', '-C', 'audio/driver', 'test'] },
  { name: 'engine', stage: 1, cmd: ['cargo', 'test', '--manifest-path', 'audio/live-df/native/Cargo.toml', '--locked'], timeout: 300 },
  { name: 'engine-model', stage: 1, cmd: ['audio/live-df/crisp-df', '--check'] },
  { name: 'accent', stage: 1, cmd: [python('accent'), 'audio/live-accent/test_clone_accent.py'], optional: python('accent') },
  { name: 'app-logic', stage: 1, cmd: ['apps/CrispMenuBar/Tests/run.sh'], env: flag('--fresh') ? { CRISP_TEST_FRESH: '1' } : {}, timeout: 300 },
  { name: 'mic', stage: 1, cmd: ['/bin/sh', '-c', 'make -C audio/live-mic test && make -C audio/live-mic test-werman'] },
  { name: 'speaker', stage: 1, cmd: ['make', '-C', 'audio/live-speaker', 'test'] },
  { name: 'recorder', stage: 1, cmd: ['make', '-C', 'audio', 'test'] },
  { name: 'call-ready', stage: 1, cmd: [`${testApp}/Contents/MacOS/Crisp`, '--self-test'] },

  // Asserts per-frame latency, so nothing else may run beside it.
  { name: 'engine-python', stage: 2, cmd: [python('df'), 'audio/live-df/test_engine.py'], optional: python('df') },
  { name: 'lifecycle', stage: 3, slow: true, cmd: [node, 'tools/test-harness/live.mjs', 'lifecycle', '--soak', value('--soak') ?? '20'], timeout: 120 + Number(value('--soak') ?? 20) },
  { name: 'accent-live', stage: 4, slow: true, cmd: [node, 'tools/test-harness/live.mjs', 'accent'], timeout: 240 },
  { name: 'signal', stage: 5, slow: true, cmd: [node, 'tools/test-harness/live.mjs', 'signal'] },
  { name: 'fallback', stage: 6, slow: true, cmd: [node, 'tools/test-harness/live.mjs', 'fallback'] },
  { name: 'app', stage: 7, slow: true, cmd: [node, 'tools/test-harness/live.mjs', 'app'] },
];
if (flag('--list')) { console.log(jobs.map(j => j.name).join('\n')); process.exit(0); }

const only = flag('--failed') ? failedNames(path.join(ROOT, 'artifacts/test-report.json')) : value('--only');
if (flag('--failed') && !only) { console.log(only === null ? 'No earlier run to repeat.' : 'Nothing failed in the last run.'); process.exit(only === null ? 64 : 0); }
let chosen;
try { chosen = selectJobs(jobs, { only, quick: flag('--quick') }); }
catch (error) { console.error(error.message); process.exit(64); }
const out = path.join(ROOT, 'artifacts');
fs.mkdirSync(path.join(out, 'test-logs'), { recursive: true });
const began = Date.now();
const home = ['Preferences', 'LaunchAgents', 'Application Support', 'Caches'].map(f => path.join(os.homedir(), 'Library', f)).concat(os.tmpdir());
const found = listing(home);
let last = {};
try { last = JSON.parse(fs.readFileSync(path.join(out, 'test-report.json'), 'utf8')); } catch {}
const before = last.results ?? [], wait = expected(chosen, last);
if (wait) console.log(`${chosen.length} checks. The last run needed ${wait} s.`);
const results = await runJobs(chosen, {
  fresh: flag('--fresh'), root: ROOT, logs: path.join(out, 'test-logs'), parallel: os.loadavg()[0] > os.cpus().length ? 3 : 6,
  onDone: r => {
    console.log(`${r.status.toUpperCase().padEnd(4)}  ${r.name.padEnd(16)} ${r.seconds.toFixed(1).padStart(6)} s${r.note ? `  ${r.note}` : ''}`);
    if (r.status === 'fail') console.log(r.tail.replace(/^/gm, '      | '));
  },
});
const summary = summarise(results, { strict: flag('--strict'), only });
const report = { finished: new Date().toISOString(), seconds: (Date.now() - began) / 1000, complete: chosen.length === jobs.length, ...summary, results: results.map(({ tail, ...r }) => r) };
fs.writeFileSync(path.join(out, 'test-report.json'), JSON.stringify(report, null, 2) + '\n');
const slow = [...results].sort((a, b) => b.seconds - a.seconds).slice(0, 3).map(r => `${r.name} ${r.seconds.toFixed(0)} s`);
console.log(`\nSlowest: ${slow.join(', ')}`);
const grown = slower(results, before);
if (grown.length) console.log(`Slower than the last run: ${grown.join('; ')}`);
if (results.some(r => r.name === 'lifecycle' && r.status !== 'skip')) {
  const file = path.join(out, 'engine-trend.json'), log = path.join(out, 'test-logs/lifecycle.log');
  let trend = [];
  try { trend = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const ms = fs.existsSync(log) ? slowestFrame(fs.readFileSync(log, 'utf8')) : null;
  if (ms) {
    console.log(`Slowest engine frame: ${ms} ms of 10${trend.length ? `; before: ${trend.slice(-5).map(t => t.ms).join(', ')}` : ''}`);
    const warning = frameWarning(trend, ms);
    if (warning) console.log(warning);
    fs.writeFileSync(file, JSON.stringify([...trend, { finished: report.finished, ms }].slice(-50), null, 1) + '\n');
  }
}
const left = leftovers(found, listing(home));
if (left.length) console.log(`Left behind by the tests: ${left.join(', ')}`);
console.log(`${summary.line} in ${report.seconds.toFixed(0)} s. Report: artifacts/test-report.json`);
process.exit(summary.ok ? 0 : 1);
