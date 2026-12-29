import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crisp-cli-'));
process.env.CRISP_HOME = path.join(tmp, 'home');
after(() => fs.rm(tmp, { recursive: true, force: true }));
const { init, create, save, dir } = await import('../lib/store.mjs');
const { writePlayer } = await import('../lib/player.mjs');
const { appStatus, runningStatus, routeLines, calls, callLine, hourly, since, nearest, loginLine, spaceLine, verdict, completion, overview, standInLines, alertLines } = await import('../lib/app-status.mjs');
const crisp = (...args) => spawnSync(process.execPath, ['lib/cli.mjs', ...args], { encoding: 'utf8' });

await init();
const m = await create('Budget call');
await save({ ...m, state: 'reviewed', createdAt: '2026-12-08T09:00:00.000Z', endedAt: '2026-12-08T09:42:10.000Z' });
await writePlayer(dir(m.id), { id: m.id, title: 'Budget call', inputs: {}, plan: { groups: {}, turns: {} },
  segments: [{ text: 'We ship the invoice on Friday', start: 65, end: 68, key: 'Remote', baseName: 'Remote', track: 'remote' }] });

test('list keeps its first three columns and adds date and length', () => {
  const [id, state, title, date, length] = crisp('list').stdout.trim().split('\t');
  assert.deepEqual([id, state, title, length], [m.id, 'reviewed', 'Budget call', '42 min']);
  assert.match(date, /^2026-12-08 \d{2}:\d{2}$/);
});

test('list --json gives the same recordings to scripts', () => {
  const all = JSON.parse(crisp('list', '--json').stdout);
  assert.deepEqual(all, [{ id: m.id, state: 'reviewed', title: 'Budget call', createdAt: '2026-12-08T09:00:00.000Z', endedAt: '2026-12-08T09:42:10.000Z' }]);
});

test('a recording is found by words of its title', async () => {
  const later = await create('Budget review with Ana');
  await save({ ...later, state: 'reviewed', createdAt: '2026-12-09T09:00:00.000Z' });
  await fs.writeFile(path.join(dir(later.id), 'review.md'), 'Later notes');
  await fs.writeFile(path.join(dir(m.id), 'review.md'), 'First notes');
  assert.match(crisp('how', 'budget').stdout, /Later notes/, 'the newest match wins');
  assert.match(crisp('how', 'CALL', 'budget').stdout, /First notes/);
  assert.match(crisp('how', m.id).stdout, /First notes/);
  assert.match(crisp('how', 'budget').stderr, /2 recordings match\. This is the newest\.\n.*Budget call/);
  assert.equal(crisp('how', 'review', 'ana').stderr, '');
  assert.ok(crisp('show', 'call').stdout.includes(m.id));
  assert.match(crisp('how', m.id.slice(0, 8)).stdout, /First notes/, 'the short ID that calls shows');
  assert.ok(crisp('show', m.id.slice(0, 13)).stdout.includes(m.id));
  assert.match(crisp('show', '00000000').stderr, /No recording has "00000000"/);
  const none = crisp('how', 'zebra');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /No reviewed recording has "zebra" in its title/);
  await fs.rm(dir(later.id), { recursive: true });
});

test('doctor names the copy that runs', () => {
  const app = '/Applications/Crisp.app';
  assert.equal(runningStatus(app, []), 'not running');
  assert.equal(runningStatus(app, [`${app}/Contents/MacOS/Crisp`]), 'running');
  assert.match(runningStatus(app, ['/x/Crisp.app/Contents/MacOS/Crisp']), /another copy runs: \/x\/Crisp\.app/);
});

test('doctor explains both call routes and the last call', async () => {
  const report = JSON.stringify({ microphone: { ready: true, device: 'USB Mic' }, speaker: { ready: false, virtualCable: false, device: 'Speakers' } });
  assert.deepEqual(routeLines(report), ['Microphone: ready (USB Mic)', 'Speaker: not ready, the virtual cable is missing']);
  assert.deepEqual(routeLines(JSON.stringify({ microphone: { virtualCable: true }, speaker: { virtualCable: true, device: 'S', helperRuns: false } })),
    ['Microphone: not ready, no device', 'Speaker: not ready, the engine does not start']);
  assert.deepEqual(routeLines('no json'), ['Call routes: the app gave no answer']);
  const file = path.join(tmp, 'calls.json');
  assert.deepEqual(calls(file), []);
  await fs.writeFile(file, JSON.stringify([{ began: Date.UTC(2026, 11, 28, 9) / 1000 - 978307200, ended: Date.UTC(2026, 11, 28, 9, 42) / 1000 - 978307200, app: 'Zoom', removed: 38, drops: 2 }]));
  assert.match(callLine(calls(file)[0]), /^2026-12-28 \d\d:\d\d, Zoom, 42 min, -38 dB noise, 2 dropouts$/);
});

test('calls lists the last calls, also as JSON', async () => {
  const file = path.join(process.env.CRISP_HOME, 'calls.json');
  assert.match(crisp('calls').stderr, /No calls/);
  const began = Date.UTC(2026, 11, 28, 9) / 1000 - 978307200;
  await fs.writeFile(file, JSON.stringify([{ began, ended: began + 1800, app: 'Meet', drops: 1, uncleaned: 45, why: 'the engine started slowly' }]));
  assert.match(crisp('calls').stdout, /^2026-12-28 \d\d:\d\d, Meet, 30 min, 1 dropout, 45 s not cleaned \(the engine started slowly\)\n$/);
  assert.equal(JSON.parse(crisp('calls', '--json').stdout)[0].began, '2026-12-28T09:00:00.000Z');
  assert.match(crisp('doctor').stdout, /Last call: 2026-12-28/);
  const bin = path.join(tmp, 'bin'), clip = path.join(tmp, 'clip');  // the real clipboard stays as it is
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, 'pbcopy'), `#!/bin/sh\ncat > '${clip}'\n`, { mode: 0o755 });
  const copied = spawnSync(process.execPath, ['lib/cli.mjs', 'calls', '--copy'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(await fs.readFile(clip, 'utf8'), copied.stdout);
  assert.match(copied.stdout, /Meet, 30 min/);
  const good = { began: began + 7200, ended: began + 9000, app: 'Zoom', drops: 0 };
  await fs.writeFile(file, JSON.stringify([good, { began, ended: began + 1800, app: 'Meet', drops: 1, uncleaned: 45 }]));
  assert.match(crisp('calls', '--rough').stdout, /^[^\n]*Meet[^\n]*\nTogether: 2 calls/);
  assert.deepEqual(JSON.parse(crisp('calls', '--rough', '--json').stdout).map(c => c.app), ['Meet']);
  assert.deepEqual(JSON.parse(crisp('calls', '--nameless', '--json').stdout).map(c => [c.app, c.drops]), [[undefined, 0], [undefined, 1]]);
  assert.doesNotMatch(crisp('calls', '--nameless').stdout, /Meet|Zoom/);
  assert.match(crisp('calls', '--since', '2026-12-28').stdout, /Meet/);
  assert.equal(crisp('calls', '--since', '2999-01-01').stdout, 'No call since 2999-01-01.\n');
  for (const wrong of ['2026-02-30', 'soon']) assert.match(crisp('calls', '--since', wrong).stderr, /--since needs today/);
  await fs.writeFile(file, JSON.stringify([good]));
  assert.equal(crisp('calls', '--rough').stdout, 'No rough call in the last 1.\n');
  await fs.rm(file);
});

test('a period starts at midnight here, and dropouts compare by the hour', () => {
  const now = new Date(2026, 0, 3, 15);
  assert.deepEqual([since('today', now), since('yesterday', now), since('7d', now), since('2026-01-02', now)], [new Date(2026, 0, 3), new Date(2026, 0, 2), new Date(2025, 11, 27), new Date(2026, 0, 2)]);
  assert.equal(since(undefined), null);
  const call = { began: '2026-12-28T09:00:00.000Z', ended: '2026-12-28T12:00:00.000Z', drops: 39 };
  assert.equal(hourly(call), 13);
  assert.match(callLine(call), /180 min, 39 dropouts \(13 an hour\)$/);
  assert.equal(hourly({ ...call, ended: '2026-12-28T09:59:00.000Z' }), null);
});

test('a call line names every microphone, and one line sums up all calls', () => {
  const call = { began: '2026-12-28T09:00:00.000Z', ended: '2026-12-28T09:50:00.000Z', app: 'Zoom', removed: 20, drops: 0 };
  assert.match(callLine({ ...call, mic: 'USB Mic', mics: ['USB Mic'], moved: 0, muted: 20, slowest: 2 }), /0 dropouts, USB Mic$/);
  assert.match(callLine({ ...call, mic: 'USB Mic', mics: ['AirPods', 'USB Mic'], moved: 1, muted: 200, slowest: 8.4 }),
    /AirPods \+ USB Mic, microphone changed 1 time, no microphone sound for 3 min, noise engine near its limit$/);
  assert.equal(overview([call]), null);
  const short = { ...call, removed: null, ended: '2026-12-28T09:01:45.000Z' };
  assert.equal(overview([short, short]), 'Together: 2 calls, 3 min', 'seconds count too');
  assert.equal(overview([call, { ...call, removed: 31, uncleaned: 3 }]), 'Together: 2 calls, 1 h 40 min, -26 dB noise on average, 1 rough');
});

test('list filters by title words, help shows one command', () => {
  assert.equal(crisp('list', 'CALL', 'budget').stdout.split('\n').length, 2);
  assert.equal(JSON.parse(crisp('list', 'budget', '--json').stdout).length, 1);
  assert.match(crisp('list', 'zebra').stderr, /No recording has "zebra"/);
  assert.equal(crisp('list', '--since', '2026-12-08').stdout.split('\n').length, 2);
  assert.match(crisp('list', '--since', '2999-01-01').stderr, /^No recording since 2999-01-01$/m);
  assert.match(crisp('list', 'budget', '--since', '2999-01-01').stderr, /^No recording has "budget" in its title, since 2999-01-01$/m);
  assert.match(crisp('help', 'list').stdout, /^bin\/crisp list .*\n$/);
  assert.match(crisp('serve', '--help').stdout, /^bin\/crisp serve .*\n$/, 'asking for help starts nothing');
  assert.ok(crisp('help', 'banana').stdout.split('\n').length > 10);
});

test('a failed review names the command that tries again', async () => {
  const s = await create('Broken call');
  await save({ ...s, state: 'needs_attention', createdAt: '2026-12-10T09:00:00.000Z' });
  assert.ok(crisp('list').stderr.includes(`bin/crisp process ${s.id}`));
  assert.doesNotMatch(crisp('list', 'budget').stderr, /process/);
  await fs.rm(dir(s.id), { recursive: true });
});

test('a call that was recorded names its recording', async () => {
  const file = path.join(process.env.CRISP_HOME, 'calls.json'), at = h => Date.UTC(2026, 11, 8) / 1000 + h * 3600 - 978307200;
  await fs.writeFile(file, JSON.stringify([{ began: at(11), ended: at(12), app: 'Zoom', drops: 0 }, { began: at(8.9), ended: at(9.8), app: 'Meet', drops: 0 }]));
  const [zoom, meet] = crisp('calls').stdout.split('\n');
  assert.doesNotMatch(zoom, /recorded/);
  assert.ok(meet.endsWith(`, recorded as ${m.id.slice(0, 8)}`), meet);
  assert.doesNotMatch(crisp('calls', '--nameless').stdout, /recorded/);
  const empty = path.join(tmp, 'no-recordings');
  await fs.mkdir(empty);
  await fs.copyFile(file, path.join(empty, 'calls.json'));
  assert.match(spawnSync(process.execPath, ['lib/cli.mjs', 'calls'], { encoding: 'utf8', env: { ...process.env, CRISP_HOME: empty } }).stdout, /Zoom/, 'works before the first recording');
  await fs.rm(file);
});

test('list shows the last ten recordings, --all shows every one', async () => {
  const more = [];
  for (let i = 1; i <= 10; i++) { const s = await create(`Weekly ${i}`); more.push(s); await save({ ...s, createdAt: `2026-12-${10 + i}T09:00:00.000Z` }); }
  const short = crisp('list'), rows = short.stdout.trim().split('\n');
  assert.equal(rows.length, 10);
  assert.match(rows.at(-1), /Weekly 10\t/, 'the newest stays at the end');
  assert.match(short.stderr, /^1 older recording\./);
  assert.equal(crisp('list', '--all').stdout.trim().split('\n').length, 11);
  assert.equal(JSON.parse(crisp('list', '--json').stdout).length, 11, 'scripts get everything');
  assert.match(crisp('list', 'budget').stdout, /Budget call/, 'a search looks at all');
  for (const s of more) await fs.rm(dir(s.id), { recursive: true });
});

test('doctor ends with one line that says ready or what to do first', () => {
  const ok = ['Microphone: ready (USB Mic)', 'Speaker: ready (Speakers)'];
  assert.equal(verdict(ok, 'running'), 'Ready for a call');
  assert.match(verdict(ok, 'not running'), /First: open Crisp$/);
  assert.match(verdict(ok, 'another copy runs: /x. Quit it'), /First: another copy/);
  assert.match(verdict([ok[0], 'Speaker: not ready, no device'], 'running'), /First: Speaker: not ready, no device$/);
  assert.match(crisp('doctor').stdout, /(Ready|Not ready) for a call[^\n]*\n$/);
});

test('doctor --json and its exit code are for scripts', () => {
  const r = crisp('doctor', '--json'), report = JSON.parse(r.stdout);
  assert.equal(r.status, report.ready ? 0 : 1);
  assert.equal(report.routes.length > 0 && typeof report.verdict, 'string');
});

test('the largest recordings come first', async () => {
  const big = await create('Long workshop');
  await save({ ...big, createdAt: '2026-12-01T09:00:00.000Z' });
  await fs.writeFile(path.join(dir(big.id), 'remote.webm'), Buffer.alloc(3 << 20, 1));
  const sorted = crisp('list', '--largest'), rows = sorted.stdout.trim().split('\n');
  assert.match(sorted.stderr, /^All 2 recordings: [345] MB\.\n$/);
  assert.match(rows[0], /\t[34] MB\tLong workshop\t/);
  assert.equal(rows.length, 2);
  const [first] = JSON.parse(crisp('list', '--largest', '--json').stdout);
  assert.ok(first.title === 'Long workshop' && first.kb >= 3072);
  await fs.rm(dir(big.id), { recursive: true });
});

test('zsh completion knows every command', () => {
  const text = crisp('completion').stdout;
  for (const c of ['list', 'doctor', 'ingest-all', 'calls']) assert.match(text, new RegExp(`'${c}:[^']+'`));
  assert.equal(spawnSync('/bin/zsh', ['-n'], { input: text }).status, 0);
  assert.match(completion("  bin/crisp x   it's"), /'x:it'\\''s'/);
  // The real function with the two zsh builtins replaced by prints.
  const tab = second => spawnSync('/bin/zsh', ['-fc', `compdef() { :; }; compadd() { print -l -- "\${(@P)2}"; }; crisp() { "$NODE" lib/cli.mjs "$@"; }\n${text}\nwords=(crisp ${second} ''); CURRENT=3; _crisp`],
    { encoding: 'utf8', env: { ...process.env, NODE: process.execPath } }).stdout;
  assert.equal(tab('play'), 'Budget call\n');
  assert.equal(tab('list'), '--all\n--largest\n--since\n--json\n');
  assert.equal(tab('models'), '');
});

test('doctor names the login item and the space of the recordings', async () => {
  const file = path.join(tmp, 'login.plist'), item = p => fs.writeFile(file, `<?xml version="1.0"?><plist version="1.0"><dict><key>ProgramArguments</key><array><string>${p}</string></array></dict></plist>`);
  assert.equal(loginLine(file), 'Launch at login: off');
  await item('/gone/Crisp.app/Contents/MacOS/Crisp');
  assert.match(loginLine(file), /\/gone\/Crisp\.app is gone/);
  await item(process.execPath);
  assert.match(loginLine(file), /not the copy in \/Applications/);
  assert.equal(spaceLine(path.join(tmp, 'nothing'), 9e9), 'Recordings: none');
  assert.match(spaceLine(path.join(process.env.CRISP_HOME, 'sessions'), 2.1e9), /1 MB\. Only 2\.1 GB free on this disk\. The largest recording is \S+, 1 MB\. bin\/crisp list --largest shows more$/);
  const prefs = path.join(tmp, 'prefs.plist');
  assert.deepEqual([standInLines(prefs), alertLines(prefs)], [[], []]);
  await fs.writeFile(prefs, '<?xml version="1.0"?><plist version="1.0"><dict><key>x</key><data>AA==</data><key>standInMicrophone</key><array><string>a.b:1</string><string>c</string></array><key>deviceNames</key><dict><key>a.b:1</key><string>USB Mic</string></dict></dict></plist>');
  assert.deepEqual(standInLines(prefs), ['Microphone: another device stands in until USB Mic is back']);
  const alerts = async (on, blocked) => { await fs.writeFile(prefs, `<?xml version="1.0"?><plist version="1.0"><dict><key>callAlerts</key><${on}/><key>callAlertsBlocked</key><${blocked}/></dict></plist>`); return alertLines(prefs).length; };
  assert.deepEqual([await alerts(true, true), await alerts(true, false), await alerts(false, true)], [1, 0, 0]);
  assert.match(spaceLine(path.join(process.env.CRISP_HOME, 'sessions'), 9e9), /^Recordings: 1, 1 MB$/);
});

test('a mistyped command gets a suggestion, not the whole help', () => {
  const wrong = crisp('lsit');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /^Unknown command: lsit\. Did you mean list\?\n.*help/);
  assert.match(crisp('docter').stderr, /mean doctor\?/);
  assert.ok(!/mean/.test(crisp('banana').stderr));
  assert.equal(nearest('x', []), null);
});

test('search finds words in titles and transcripts, and says when there is nothing', () => {
  const hit = crisp('search', 'the', 'invoice');
  assert.equal(hit.status, 0, hit.stderr);
  assert.match(hit.stdout, /Budget call/);
  assert.match(hit.stdout, /01:05\s+We ship the invoice on Friday/);
  assert.ok(hit.stdout.includes(m.id));
  const none = crisp('search', 'zebra');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /No matches/);
  assert.match(crisp('search').stderr, /Usage/);
});

test('app status reports a missing, a current and an old app', async () => {
  const app = path.join(tmp, 'Crisp.app'), sources = path.join(tmp, 'Sources');
  assert.match(appStatus(app, sources), /not installed/);
  await fs.mkdir(path.join(app, 'Contents/MacOS'), { recursive: true });
  await fs.mkdir(sources);
  await fs.writeFile(path.join(app, 'Contents/Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.0.0</string><key>CrispCommit</key><string>abc123</string></dict></plist>');
  await fs.writeFile(path.join(app, 'Contents/MacOS/Crisp'), '');
  await fs.writeFile(path.join(sources, 'a.swift'), '');
  const at = s => new Date(Date.now() + s * 1000);
  await fs.utimes(path.join(sources, 'a.swift'), at(-60), at(-60));
  assert.match(appStatus(app, sources), /1\.0\.0 \(abc123\), up to date/);
  await fs.utimes(path.join(sources, 'a.swift'), at(60), at(60));
  assert.match(appStatus(app, sources), /older than the project.*bin\/install-app/);
});
