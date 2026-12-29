// Runs named jobs stage by stage, in parallel within a stage. Exit code 77 means "skipped, with a reason".
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

const SKIP = 77;
const running = new Set();
const killGroup = child => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
process.on('exit', () => running.forEach(killGroup));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(130));

export function selectJobs(jobs, { only, quick } = {}) {
  const names = only?.split(',').map(s => s.trim()).filter(Boolean);
  const unknown = names?.filter(n => !jobs.some(j => j.name === n)) ?? [];
  if (unknown.length) throw new Error(`Unknown job: ${unknown.join(', ')}. See --list.`);
  return jobs.filter(j => j.stage === 0 || (names ? names.includes(j.name) : !(quick && j.slow)));
}

/** Names that failed in the last report, '' when none did, null without a report. */
export function failedNames(report) {
  if (!fs.existsSync(report)) return null;
  return JSON.parse(fs.readFileSync(report, 'utf8')).results.filter(r => r.status === 'fail').map(r => r.name).join();
}

// Hash of every input file, so a build is repeated only when something it reads has changed.
export function fingerprint(root, inputs, extra = '') {
  const hash = createHash('sha256').update(extra);
  const add = file => {
    const full = path.resolve(root, file), info = fs.statSync(full, { throwIfNoEntry: false });
    hash.update(`${file}\0`);
    if (info?.isDirectory()) for (const name of fs.readdirSync(full).sort()) add(path.join(file, name));
    else if (info) hash.update(fs.readFileSync(full));
  };
  inputs.forEach(add);
  return hash.digest('hex');
}

function runOne(job, { root, logs, fresh }) {
  const began = Date.now();
  const result = (status, note = '', tail = '') => ({ name: job.name, status, note, tail, seconds: (Date.now() - began) / 1000 });
  if (job.optional && !fs.existsSync(path.resolve(root, job.optional))) return result('skip', `not installed: ${job.optional}`);
  const stamp = job.output && path.resolve(root, `${job.output}.stamp`);
  const now = stamp && fingerprint(root, job.inputs, `${job.cmd.join(' ')}${job.version ?? ''}`);
  if (stamp && !fresh && fs.existsSync(path.resolve(root, job.output)) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === now) return result('pass', 'unchanged, not built again');
  if (stamp) fs.rmSync(stamp, { force: true });
  return new Promise(done => {
    const child = spawn(job.cmd[0], job.cmd.slice(1), { cwd: root, env: { ...process.env, ...job.env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    running.add(child);
    let text = '', late = false;
    const limit = job.timeout ?? 180;
    const timer = setTimeout(() => { late = true; killGroup(child); }, limit * 1000);
    const finish = (code, problem) => {
      if (!running.delete(child)) return;
      clearTimeout(timer);
      fs.writeFileSync(path.join(logs, `${job.name}.log`), text);
      // A long list of tests hides the failed one far above its end.
      const lines = text.trimEnd().split('\n'), tail = [...lines.slice(0, -25).filter(l => /^\s*not ok /.test(l)).slice(0, 10), ...lines.slice(-25)].join('\n');
      if (late) done(result('fail', `timed out after ${limit} s`, tail));
      else if (code === 0) { if (stamp) fs.writeFileSync(stamp, now); done(result('pass')); }
      else if (code === SKIP) done(result('skip', text.trim().split('\n').at(-1).replace(/^SKIP\s+/, '')));
      else done(result('fail', problem ?? `exit code ${code}`, tail));
    };
    child.stdout.on('data', d => { text += d; });
    child.stderr.on('data', d => { text += d; });
    child.on('error', error => finish(null, error.message));
    child.on('close', code => finish(code));
  });
}

export async function runJobs(jobs, options) {
  const results = [];
  let broken = null;
  for (const stage of [...new Set(jobs.map(j => j.stage))].sort((a, b) => a - b)) {
    const queue = jobs.filter(j => j.stage === stage);
    const worker = async () => {
      for (let job; (job = queue.shift());) {
        const r = broken ? { name: job.name, status: 'fail', note: `not run: ${broken} failed`, tail: '', seconds: 0 } : await runOne(job, options);
        results.push(r);
        options.onDone(r);
      }
    };
    await Promise.all(Array.from({ length: options.parallel }, worker));
    if (stage === 0) broken = results.filter(r => r.status === 'fail').map(r => r.name).join(', ') || null;
  }
  return results;
}

export function summarise(results, { strict, only } = {}) {
  const count = status => results.filter(r => r.status === status).length;
  const [passed, failed, skipped] = ['pass', 'fail', 'skip'].map(count);
  const ok = failed === 0 && !((strict || only) && skipped);
  return { ok, passed, failed, skipped, line: `${ok ? 'PASSED' : 'FAILED'}: ${passed} passed, ${failed} failed, ${skipped} skipped` };
}

/** Everything directly inside a few folders, to compare before and after a run. */
export function listing(folders) {
  return folders.flatMap(f => { try { return fs.readdirSync(f).map(n => path.join(f, n)); } catch { return []; } });
}

/** What a run left behind. Only names that belong to Crisp or its test programs. */
export function leftovers(before, after) {
  const old = new Set(before);
  return after.filter(f => !old.has(f) && /crisp|-tests\b/i.test(path.basename(f)));
}

/** Milliseconds of the slowest engine frame, from the log of the lifecycle job. */
export function slowestFrame(log) {
  const ms = /slowest frame stays under its 10 ms \(([\d.]+) ms\)/.exec(log)?.[1];
  return ms ? Number(ms) : null;
}

/** macOS lowers the clock between frames on a quiet Mac: the same engine then needs up to 3.5 ms, not 1 ms.
 *  A warning when the slowest frame is far above the usual one and no longer tiny, or null. */
export function frameWarning(trend, ms) {
  const last = trend.slice(-5).map(t => t.ms).sort((a, b) => a - b), usual = last[Math.floor(last.length / 2)];
  return last.length >= 3 && ms >= 5 && ms > usual * 2 ? `The slowest engine frame grew from about ${usual} ms to ${ms} ms. Run bin/crisp-test --only lifecycle on a quiet Mac.` : null;
}

/** Seconds of the last run with the same jobs, or null. */
export function expected(chosen, before) {
  const names = list => list.map(j => j.name).sort().join();
  return before?.seconds && names(chosen) === names(before.results ?? []) ? Math.round(before.seconds) : null;
}

/** Jobs that need clearly more time than in the last run, for example "signal 60 s, was 33 s". */
export function slower(results, before = []) {
  const old = new Map(before.filter(r => r.status === 'pass').map(r => [r.name, r.seconds]));
  return results.filter(r => r.status === 'pass' && r.seconds > old.get(r.name) * 1.5 && r.seconds - old.get(r.name) >= 5)
    .map(r => `${r.name} ${r.seconds.toFixed(0)} s, was ${old.get(r.name).toFixed(0)} s`);
}
