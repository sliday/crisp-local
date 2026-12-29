// Runs bin/install-app in a scratch folder with a small stand-in for Crisp. /Applications and the real app stay untouched.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crisp-install-')));
const at = (...p) => path.join(tmp, ...p);
const started = [];
after(() => { for (const p of started) p.kill('SIGKILL'); fs.rmSync(tmp, { recursive: true, force: true }); });

// `Crisp call N`: N seconds with an engine child. `Crisp raw N`: the same time without one.
fs.writeFileSync(at('fake.c'), `#include <stdlib.h>
#include <string.h>
#include <unistd.h>
int main(int c, char **v) {
  if (c > 1 && !strcmp(v[1], "--self-test")) return SELFTEST;
  if (!strcmp(v[1], "call") && !fork()) { sleep(atoi(v[2])); return 0; }
  sleep(atoi(v[2])); return 0;
}`);
function app(name, selfTest) {
  const dir = at(name, 'Crisp.app/Contents');
  fs.mkdirSync(path.join(dir, 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Crisp</string><key>CFBundleIdentifier</key><string>test.crisp.fake</string><key>CrispCommit</key><string>${name}</string></dict></plist>`);
  for (const [cmd, ...args] of [['cc', `-DSELFTEST=${selfTest}`, at('fake.c'), '-o', path.join(dir, 'MacOS/Crisp')], ['codesign', '-s', '-', at(name, 'Crisp.app')]]) {
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  return at(name, 'Crisp.app');
}
const one = app('one', 0), two = app('two', 1), bad = app('bad', 134);
for (const d of ['dest', 'work', 'bin', 'trash']) fs.mkdirSync(at(d));
// Stands in for macOS: names the program that holds an audio device.
fs.writeFileSync(at('bin/pmset'), `#!/bin/sh\ncat '${at('holder')}' 2>/dev/null\n`, { mode: 0o755 });
const env = { ...process.env, HOME: at('home'), PATH: `${at('bin')}:${process.env.PATH}`, CRISP_INSTALL_DIR: at('dest'), CRISP_INSTALL_WORK: at('work'), CRISP_TRASH: at('trash'), CRISP_TEST_REPORT: at('report.json') };
const install = (from, ...args) => spawnSync('bin/install-app', args, { encoding: 'utf8', env: { ...env, CRISP_INSTALL_FROM: from }, timeout: 40000 });
const crisp = (...args) => { const p = spawn(at('dest/Crisp.app/Contents/MacOS/Crisp'), args.map(String), { stdio: 'ignore' }); started.push(p); return p; };
const commit = () => /<string>(one|two|bad)</.exec(fs.readFileSync(at('dest/Crisp.app/Contents/Info.plist'), 'utf8'))[1];
const ended = p => new Promise(done => p.exitCode !== null || p.signalCode ? done() : p.once('exit', done));
const clean = () => assert.deepEqual(fs.readdirSync(at('dest')), ['Crisp.app'], 'no half copy stays');
const pause = ms => new Promise(done => setTimeout(done, ms));

test('install-app never replaces Crisp in a call', { timeout: 90000 }, async () => {
  const first = install(one);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(!/Last test run/.test(first.stdout), 'no report, no claim');
  fs.writeFileSync(at('report.json'), '{"passed":27,"failed":0,"complete":true}');
  assert.equal(commit(), 'one');

  let p = crisp('call', 3);
  await pause(300);
  let r = install(two);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /working in a call/);
  assert.equal(p.exitCode, null, 'the running app was not stopped');
  await ended(p);

  p = crisp('raw', 3);
  fs.writeFileSync(at('holder'), `Created for PID: ${p.pid}. \n`);
  r = install(two);
  assert.match(r.stderr, /working in a call/, 'sound without an engine is also a call');
  await ended(p);
  fs.rmSync(at('holder'));

  // The call starts while the new copy is written.
  fs.writeFileSync(at('bin/ditto'), `#!/bin/sh\n/usr/bin/ditto "$@"\n'${at('dest/Crisp.app/Contents/MacOS/Crisp')}' call 3 >/dev/null 2>&1 &\nsleep 0.3\n`, { mode: 0o755 });
  r = install(two);
  fs.rmSync(at('bin/ditto'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /started during the install/);
  assert.equal(commit(), 'one');
  clean();
  await pause(3200);

  const prefs = at('home/Library/Application Support/Crisp Audio Setup');
  fs.mkdirSync(prefs, { recursive: true });
  fs.writeFileSync(path.join(prefs, 'devices.json'), '{\n  "menuAutoDetect" : false\n}');
  p = crisp('call', 3);
  await pause(300);
  assert.match(install(two, '--wait').stderr, /Auto-detect is off/, 'waiting would never end');
  await ended(p);
  fs.rmSync(prefs, { recursive: true });

  p = crisp('call', 4);
  await pause(1200);
  const before = Date.now();
  r = install(two, '--wait');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /in a call \(for 00:0\d\)/);
  assert.match(r.stdout, /cannot start yet/, 'a missing device does not stop the install');
  assert.ok(Date.now() - before > 2500, 'the install waited for the end of the call');
  assert.match(r.stdout, /It replaces the copy from \d{4}-\d\d-\d\d \d\d:\d\d\. Changed since then: (no app code|\w+(, \w+)*)\n/);
  assert.match(r.stdout, /Last test run: 27 passed, 0 failed\n/);
  const names = /since then: (.*)/.exec(r.stdout)[1].split(', ');
  assert.equal(new Set(names).size, names.length, 'each file once');
  assert.equal(commit(), 'two');
  clean();
});

test('a new app that crashes does not replace a working one, and the old copy can come back', { timeout: 60000 }, () => {
  const r = install(bad);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not start/);
  assert.equal(commit(), 'two');
  clean();
  assert.match(install(one, '--list').stdout, /^\d{4}-\d\d-\d\d \d\d:\d\d  one\n$/);
  assert.equal(install(one, '--rollback').status, 0);
  assert.equal(commit(), 'one');
  fs.writeFileSync(at('report.json'), '{"passed":6,"failed":0}');
  fs.utimesSync(at('report.json'), 1, 1);
  assert.match(install(one).stdout, /0 failed \(not all checks\), \d+ days ago\. The code changed after it/);
  for (const from of [two, one, two]) assert.equal(install(from).status, 0);
  assert.equal(install(one, '--rollback').status, 0, 'installs in one second keep separate copies');
  assert.equal(commit(), 'one');
  assert.ok(fs.readdirSync(at('work/previous')).every(d => fs.readdirSync(at('work/previous', d)).join() === 'Contents'));
  assert.equal(install(one, '--nonsense').status, 64);
});
