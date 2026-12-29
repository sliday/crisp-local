import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runJobs, summarise, selectJobs, failedNames, slower, leftovers, slowestFrame, frameWarning, expected } from '../tools/test-harness/runner.mjs';
import { mixNoise, analyse, readWav, writeWav } from '../tools/test-harness/signal.mjs';

const sh = (name, script, extra = {}) => ({ name, stage: 1, cmd: ['/bin/sh', '-c', script], ...extra });
async function run(jobs) {
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-runner-'));
  try { return await runJobs(jobs, { root: '/', logs, parallel: 4, onDone() {} }); }
  finally { fs.rmSync(logs, { recursive: true, force: true }); }
}
const byName = results => Object.fromEntries(results.map(r => [r.name, r]));

test('a failing, hung or missing command fails the run and keeps its output', async () => {
  const results = await run([sh('good', 'exit 0'), sh('bad', 'echo reason; exit 3'), sh('hung', 'sleep 30', { timeout: 0.3 }), { name: 'gone', stage: 1, cmd: ['/no/such/command'] }]);
  const r = byName(results);
  assert.deepEqual([r.good.status, r.bad.status, r.hung.status, r.gone.status], ['pass', 'fail', 'fail', 'fail']);
  assert.match(r.bad.tail, /reason/);
  assert.match(r.hung.note, /timed out/);
  assert.equal(summarise(results, {}).ok, false);
});

test('the report names a failed test that stands far above the end', async () => {
  const r = byName(await run([sh('js', 'echo "not ok 7 - the lost one"; for i in $(seq 60); do echo "ok $i"; done; exit 1')]));
  assert.match(r.js.tail, /the lost one/);
  assert.equal(r.js.tail.split('\n').length, 26);
});

test('a skip is reported with its reason and fails only a strict run', async () => {
  const results = await run([sh('live', 'echo "SKIP  live: a call is on"; exit 77'), sh('extra', 'exit 0', { optional: 'no/such/file' })]);
  const r = byName(results);
  assert.equal(r.live.status, 'skip');
  assert.match(r.live.note, /a call is on/);
  assert.equal(r.extra.status, 'skip');
  assert.equal(summarise(results, {}).ok, true);
  assert.equal(summarise(results, { strict: true }).ok, false);
  assert.equal(summarise(results, { only: 'signal' }).ok, false, 'a job asked for by name must run');
});

test('a failed build stops later stages instead of testing stale binaries', async () => {
  const r = byName(await run([sh('build', 'exit 1', { stage: 0 }), sh('later', 'exit 0', { stage: 2 })]));
  assert.equal(r.later.status, 'fail');
  assert.match(r.later.note, /build/);
});

test('a build runs again only when an input changed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-stamp-'));
  try {
    const at = f => path.join(dir, f);
    fs.mkdirSync(at('src'));
    fs.writeFileSync(at('src/a'), '1');
    const job = sh('build', `echo x >> ${at('runs')}; touch ${at('out')}; exit $(cat ${at('code')})`, { inputs: [at('src')], output: at('out') });
    const go = async code => { fs.writeFileSync(at('code'), String(code)); await run([job]); return fs.readFileSync(at('runs'), 'utf8').length / 2; };
    assert.equal(await go(0), 1);
    assert.equal(await go(0), 1, 'unchanged');
    fs.writeFileSync(at('src/a'), '2');
    assert.equal(await go(1), 2);
    assert.equal(await go(0), 3, 'a failed build is never reused');
    fs.rmSync(at('out'));
    assert.equal(await go(0), 4, 'a missing result is built again');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('job selection keeps the builds and rejects unknown names', () => {
  const jobs = [{ name: 'b', stage: 0 }, { name: 'x', stage: 1 }, { name: 'y', stage: 2, slow: true }];
  assert.deepEqual(selectJobs(jobs, { only: 'y' }).map(j => j.name), ['b', 'y']);
  assert.deepEqual(selectJobs(jobs, { quick: true }).map(j => j.name), ['b', 'x']);
  assert.throws(() => selectJobs(jobs, { only: 'typo' }), /Unknown job: typo/);
});

test('a second run can repeat only what failed', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-report-')), 'report.json');
  assert.equal(failedNames(file), null, 'no earlier run');
  fs.writeFileSync(file, JSON.stringify({ results: [{ name: 'x', status: 'fail' }, { name: 'y', status: 'pass' }, { name: 'z', status: 'fail' }] }));
  assert.equal(failedNames(file), 'x,z');
  fs.writeFileSync(file, JSON.stringify({ results: [{ name: 'y', status: 'pass' }] }));
  assert.equal(failedNames(file), '');
  fs.rmSync(path.dirname(file), { recursive: true });
});

test('signal analysis measures delay, level, noise and gaps', () => {
  const rate = 48000;
  let seed = 7;
  const random = () => ((seed = seed * 16807 % 2147483647) / 2147483647) * 2 - 1;
  const speech = Float32Array.from({ length: rate * 5 }, (_, i) => random() * (0.6 + 0.4 * Math.sin(i / 2900)) * (0.6 + 0.4 * Math.sin(i / 7100)));
  const noise = Float32Array.from({ length: rate }, random);
  const scene = mixNoise(speech, noise, { seconds: 7, snrDb: 8 });
  const { clean, mixed } = scene;
  const late = (x, gain, cut) => {
    const out = new Float32Array(rate * 8);
    x.forEach((v, i) => { out[i + 12345] = v * gain; });
    if (cut) out.fill(0, 12345 + rate * 2, 12345 + rate * 2 + rate / 5);
    return out;
  };
  const good = analyse(late(clean, 0.5), clean, scene);
  assert.equal(good.lag, 12345);
  assert.ok(good.correlation > 0.999 && Math.abs(good.gainDb + 6) < 0.1 && good.noiseDb < -60 && good.gapMs === 0, JSON.stringify(good));
  const noisy = analyse(late(mixed, 1), clean, scene);
  assert.ok(Math.abs(noisy.noiseDb) < 0.5, JSON.stringify(noisy));
  const broken = analyse(late(clean, 1, true), clean, scene);
  assert.ok(broken.gapMs >= 120 && broken.gapMs <= 200, JSON.stringify(broken));
  const cutShort = late(clean, 1);
  cutShort.fill(0, 12345 + rate * 5);
  const ended = analyse(cutShort, clean, scene);
  assert.ok(ended.gapMs > 700, JSON.stringify(ended));
  const jumped = late(clean, 1);
  jumped.copyWithin(12345 + rate * 3, 12345 + rate * 3 + 96);   // 2 ms lost
  assert.equal(good.slipMs, 0);
  assert.ok(Math.abs(analyse(jumped, clean, scene).slipMs + 2) < 0.1);
  const silent = analyse(new Float32Array(rate * 8), clean, scene);
  assert.ok(!(silent.correlation > 0.1), JSON.stringify(silent));
});

test('WAV files survive a round trip', () => {
  const file = path.join(os.tmpdir(), `crisp-wav-${process.pid}.wav`);
  try {
    writeWav(file, Float32Array.of(0, 0.5, -0.5, 1), 48000);
    const back = readWav(file, 48000);
    assert.equal(back.length, 4);
    assert.ok(Math.abs(back[1] - 0.5) < 1e-3 && Math.abs(back[2] + 0.5) < 1e-3);
  } finally { fs.rmSync(file, { force: true }); }
});

test('a check that became much slower is named', () => {
  const run = (name, seconds, status = 'pass') => ({ name, seconds, status });
  assert.deepEqual(slower([run('a', 20), run('b', 3), run('c', 11), run('new', 50), run('d', 90, 'fail')],
    [run('a', 10), run('b', 1), run('c', 10), run('d', 10)]), ['a 20 s, was 10 s']);
  assert.deepEqual(slower([run('a', 20)], undefined), []);
});

test('a run names the files it left behind, and nothing of other apps', () => {
  assert.deepEqual(leftovers(['/p/app.crisp.plist'], ['/p/app.crisp.plist', '/p/controller-tests.plist', '/t/crisp-cli-x', '/p/com.other.plist']), ['/p/controller-tests.plist', '/t/crisp-cli-x']);
});

test('a much slower engine frame gives a warning, a small change does not', () => {
  const trend = [1.03, 1.78, 1.2].map(ms => ({ ms }));
  assert.equal(frameWarning(trend, 4.9), null, 'a low clock is no trend');
  assert.match(frameWarning(trend, 5.1), /from about 1\.2 ms to 5\.1 ms/);
  assert.equal(frameWarning([...trend, { ms: 4 }, { ms: 4 }, { ms: 4 }], 6), null, 'a busy Mac was usual');
  assert.equal(frameWarning(trend.slice(1), 9), null, 'two runs are no trend');
});

test('the expected time comes only from a run of the same checks', () => {
  const last = { seconds: 197.4, results: [{ name: 'a' }, { name: 'b' }] };
  assert.equal(expected([{ name: 'b' }, { name: 'a' }], last), 197);
  assert.equal(expected([{ name: 'a' }], last), null);
  assert.equal(expected([], {}), null);
});

test('the slowest engine frame is read from the live log', () => {
  assert.equal(slowestFrame('PASS  the slowest frame stays under its 10 ms (1.28 ms)\nPASS  x'), 1.28);
  assert.equal(slowestFrame('FAIL  the slowest frame stays under its 10 ms (not reported)'), null);
});
