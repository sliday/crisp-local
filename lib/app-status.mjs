import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const time = file => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** Says which copy of Crisp runs, from the paths of all running programs with that name. */
export function runningStatus(app, programs) {
  const other = programs.find(p => p !== path.join(app, 'Contents/MacOS/Crisp'));
  if (other) return `another copy runs: ${other.replace('/Contents/MacOS/Crisp', '')}. Quit it, then open ${app}`;
  return programs.length ? 'running' : 'not running';
}

/** Paths of all running copies. Copies made by the tests do not count. */
export function runningCopies() {
  return spawnSync('/bin/ps', ['-axo', 'comm='], { encoding: 'utf8' }).stdout.split('\n').map(p => p.trim())
    .filter(p => p.endsWith('/Contents/MacOS/Crisp') && !p.includes('/apps/CrispMenuBar/.build/'));
}

/** One line about the installed menu bar app: its version, and whether the project holds newer code. */
export function appStatus(app, sources) {
  const r = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' });
  if (r.status !== 0) return `${app}: not installed. Run bin/install-app`;
  const info = JSON.parse(r.stdout);
  const built = time(path.join(app, 'Contents/MacOS/Crisp'));
  const older = fs.readdirSync(sources).some(f => f.endsWith('.swift') && time(path.join(sources, f)) > built);
  const version = `${info.CFBundleShortVersionString ?? '?'}${info.CrispCommit ? ` (${info.CrispCommit})` : ''}`;
  return `${app}: ${version}, ${older ? 'older than the project. Run bin/install-app' : 'up to date'}`;
}

/** Says for each side whether a call can start, from the JSON of `Crisp --self-test`. */
export function routeLines(text) {
  let report;
  try { report = JSON.parse(text); } catch { return ['Call routes: the app gave no answer']; }
  return [['Microphone', report.microphone], ['Speaker', report.speaker]].map(([name, r = {}]) => {
    if (r.ready) return `${name}: ready (${r.device})`;
    return `${name}: not ready, ${r.virtualCable === false ? 'the virtual cable is missing' : !r.device ? 'no device' : 'the engine does not start'}`;
  });
}

/** One line at the end of doctor: ready, or what to do first. */
export function verdict(routes, running) {
  const broken = routes.find(r => !/: ready /.test(r));
  const first = broken ?? (running === 'not running' ? 'open Crisp' : running !== 'running' && running);
  return first ? `Not ready for a call. First: ${first}` : 'Ready for a call';
}

/** Opens no audio device. */
export function selfTest(app) {
  return spawnSync(path.join(app, 'Contents/MacOS/Crisp'), ['--self-test'], { encoding: 'utf8', timeout: 20000 }).stdout ?? '';
}

/** The call list that the menu bar app keeps, newest first, with normal dates. */
export function calls(file) {
  let all;
  try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  const date = s => new Date((s + 978307200) * 1000).toISOString();  // Swift counts seconds from 2001
  return all.map(c => ({ ...c, began: date(c.began), ended: date(c.ended) }));
}

/** Dropouts for each hour, from one hour on. The same rule as in the app. */
export function hourly(call) {
  const hours = (new Date(call.ended) - new Date(call.began)) / 3600000;
  return call.drops > 0 && hours >= 1 ? Math.round(call.drops / hours) : null;
}

/** Start of a period: today, yesterday, a date, or a number of days such as 7d. Null when it is none of these. */
export function since(text, now = new Date()) {
  const day = n => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
  if (text === 'today' || text === 'yesterday') return day(text === 'today' ? 0 : 1);
  const days = /^(\d{1,4})d$/.exec(text ?? ''), date = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text ?? '');
  if (days) return day(Number(days[1]));
  if (!date) return null;
  const [y, m, d] = date.slice(1).map(Number), at = new Date(y, m - 1, d);
  return at.getMonth() === m - 1 && at.getDate() === d ? at : null;
}

/** A call without the names of apps and devices, for a public report. */
export function nameless({ app, mic, mics, recording, ...call }) {
  return call;
}

export function callLine(call) {
  const began = new Date(call.began);
  const when = new Date(began - began.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ');
  return `${[when, call.app, `${Math.floor((new Date(call.ended) - began) / 60000)} min`, call.removed && `-${call.removed} dB noise`,
    `${call.drops} dropout${call.drops === 1 ? '' : 's'}${hourly(call) ? ` (${hourly(call)} an hour)` : ''}`, call.uncleaned >= 1 && `${Math.round(call.uncleaned)} s not cleaned${call.why ? ` (${call.why})` : ''}`,
    call.mics?.length > 1 ? call.mics.join(' + ') : call.mic, call.moved > 0 && `microphone changed ${call.moved} time${call.moved === 1 ? '' : 's'}`,
    call.muted >= 60 && `no microphone sound for ${Math.floor(call.muted / 60)} min`, call.slowest >= 8 && 'noise engine near its limit', call.recording && `recorded as ${call.recording.slice(0, 8)}`].filter(Boolean).join(', ')}`;
}

/** Trouble that you or the callers could hear. The same limits as in the app. */
export const rough = call => call.drops >= 20 || call.uncleaned >= 1;

/** All calls in one line, from two calls on. The same words as in the app. */
export function overview(all) {
  if (all.length < 2) return null;
  const minutes = Math.floor(all.reduce((n, c) => n + (new Date(c.ended) - new Date(c.began)), 0) / 60000), noise = all.map(c => c.removed).filter(Boolean);
  const bad = all.filter(rough).length;
  return [`Together: ${all.length} calls`, minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`,
    noise.length && `-${Math.round(noise.reduce((a, b) => a + b) / noise.length)} dB noise on average`, bad && `${bad} rough`].filter(Boolean).join(', ');
}

/** The known command closest to a mistyped one, or null when nothing is near. */
export function nearest(word, known) {
  const distance = (a, b) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
      row = next;
    }
    return row[b.length];
  };
  const [best] = known.map(k => [distance(word, k), k]).sort((a, b) => a[0] - b[0]);
  return best && best[0] <= (word.length < 4 ? 1 : 2) ? best[1] : null;
}

/** Says which app macOS opens at login, from the login item that Crisp writes. */
export function loginLine(file) {
  const r = spawnSync('/usr/bin/plutil', ['-extract', 'ProgramArguments.0', 'raw', '-o', '-', file], { encoding: 'utf8' });
  if (r.status !== 0) return 'Launch at login: off';
  const program = r.stdout.trim(), app = program.replace('/Contents/MacOS/Crisp', '');
  if (!fs.existsSync(program)) return `Launch at login: ${app} is gone. Turn it off and on in Crisp settings`;
  return `Launch at login: ${app}${app === '/Applications/Crisp.app' ? '' : ' (not the copy in /Applications)'}`;
}

/** Says which device waits for its return while a stand-in works, from the preferences of the app. */
export function standInLines(file) {
  const read = key => { try { return JSON.parse(spawnSync('/usr/bin/plutil', ['-extract', key, 'json', '-o', '-', file], { encoding: 'utf8' }).stdout); } catch { return null; } };
  const names = read('deviceNames') ?? {};
  return ['Microphone', 'Speaker'].flatMap(side => {
    const pair = read(`standIn${side}`);
    return pair?.length === 2 ? [`${side}: ${names[pair[1]] ?? 'another device'} stands in until ${names[pair[0]] ?? 'your own device'} is back`] : [];
  });
}

/** Says when you want notifications but macOS hides them. */
export function alertLines(file) {
  const on = key => spawnSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', file], { encoding: 'utf8' }).stdout.trim() === 'true';
  return on('callAlerts') && on('callAlertsBlocked') ? ['Notifications: macOS blocks them. Allow Crisp in System Settings → Notifications'] : [];
}

/** The recording made during a call, from the start and end times of both. */
export function recorded(call, sessions) {
  const at = t => new Date(t).getTime();
  return sessions.find(s => at(s.createdAt) < at(call.ended) && at(s.endedAt) > at(call.began)) ?? null;
}

/** Number of recordings, the space they use on disk, and a warning when little space is left. */
export function spaceLine(folder, free = null) {
  let count = 0;
  try { count = fs.readdirSync(folder).filter(n => !n.startsWith('.')).length; } catch {}
  try { const s = fs.statfsSync(path.dirname(folder)); free ??= s.bavail * s.bsize; } catch {}
  let low = free !== null && free < 5e9 ? `. Only ${(free / 1e9).toFixed(1)} GB free on this disk` : '';
  if (!count) return `Recordings: none${low}`;
  if (low) {
    const [[name, most] = []] = [...sizes(folder)].sort((a, b) => b[1] - a[1]);
    if (name) low += `. The largest recording is ${name}, ${Math.ceil(most / 1024)} MB. bin/crisp list --largest shows more`;
  }
  const kb = Number(spawnSync('/usr/bin/du', ['-sk', folder], { encoding: 'utf8' }).stdout.split('\t')[0]);
  return `Recordings: ${count}, ${kb >= 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : `${Math.ceil(kb / 1024)} MB`}${low}`;
}

/** Space of each folder on disk in KB, by folder name. */
export function sizes(folder) {
  const out = spawnSync('/usr/bin/du', ['-k', '-d', '1', folder], { encoding: 'utf8' }).stdout ?? '';
  return new Map(out.split('\n').filter(Boolean).map(l => l.split('\t')).filter(([, p]) => p !== folder).map(([kb, p]) => [path.basename(p), Number(kb)]));
}

/** Completion for zsh: commands and options from the help text, and titles of finished recordings. */
export function completion(help) {
  const known = new Map([...help.matchAll(/^ *bin\/crisp ([a-z-]+).*?(?: {2,}(.*))?$/gm)].map(m => [m[1], m[2] ?? '']));
  const rows = [...known].map(([k, text]) => `  '${`${k}:${text}`.replaceAll("'", "'\\''")}'`);
  const options = [...known.keys()].map(k => [k, [...new Set(helpFor(help, k).split('\n').flatMap(l => l.split(/ {2,}/)[0].match(/--[a-z-]+/g) ?? []))]]).filter(([, o]) => o.length);
  return `_crisp() {\n  local -a commands=(\n${rows.map(r => `  ${r}`).join('\n')}\n  )\n  if (( CURRENT == 2 )); then _describe command commands\n  elif (( CURRENT == 3 )) && [[ $words[2] == (play|how|show) ]]; then\n    local -a titles=(\${(f)"$(\${~words[1]} list --all 2>/dev/null | awk -F'\\t' '$2 == "reviewed" || $2 == "ingested" { print $3 }')"})\n    compadd -a titles\n  fi\n  local -A known=(${options.map(([k, o]) => `${k} '${o.join(' ')}'`).join(' ')})\n  local -a options=(\${=known[$words[2]]})\n  (( CURRENT > 2 && $#options )) && compadd -a options\n}\ncompdef _crisp crisp`;
}

/** The help lines of one command, or null. */
export function helpFor(help, command) {
  const lines = help.split('\n').filter(l => l.trim().split(/\s+/).slice(0, 2).join(' ') === `bin/crisp ${command}`);
  return lines.length ? lines.map(l => l.trim()).join('\n') : null;
}
