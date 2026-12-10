import {constants as F, promises as fs} from 'node:fs';
import path from 'node:path';
import {audited} from '../review/review.mjs';

// Read only the artifact produced by review/process. Links, Markdown includes,
// and even a redirected review.md are never sources of evidence.
const MAX_BYTES = 1024 * 1024;
async function localReport(dir) {
  let file;
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return '';
    file = await fs.open(path.join(dir, 'review.md'), F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
    const st = await file.stat();
    if (!st.isFile() || st.nlink !== 1 || st.size > MAX_BYTES) return '';
    return await file.readFile('utf8');
  } catch (e) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EMLINK'].includes(e.code)) return '';
    throw e;
  } finally {
    await file?.close();
  }
}

const clean = s => s.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/gu, ' ').trim();
// Undo exactly the literal escapes emitted by review/review.mjs, not Markdown.
const unescape = s => s.replace(/\\([\\`*_#>!|\[\]<>])/g, '$1');
const limits = {summary: 8, actions: 6};
const actionSuffix = ' (speaker’s own words; no inferred deadline)';
const selfName = process.env.CRISP_SELF_NAME || 'Me';
function evidenceName(s) {
  const name = clean(s.speaker);
  if (!name || name.length > 90) return 'Unknown';
  if (name === selfName && ['estimated', 'unresolved'].includes(s.speakerTrust)) return `Possible ${selfName} (unconfirmed)`;
  if (s.speakerSource === 'voice-match' && s.speakerTrust === 'estimated') return `${name} (suggested)`;
  return name;
}

export async function readReviewNotes(dir, segments) {
  const result = {summary: [], actions: []};
  const report = await localReport(dir);
  if (!report || !Array.isArray(segments)) return result;
  // Producer status is the paragraph immediately after the title. Even stale
  // bullets must not become findings in a report with zero completed windows.
  const status = report.split(/\r?\n/, 3)[2] || '';
  if (status === 'No local model used. No AI conclusions.' || status.startsWith('Local review unavailable or incomplete (0/')) return result;
  const byTime = new Map();
  for (const [index, s] of segments.entries()) {
    if (!s || !Number.isFinite(s.start) || s.start < 0 || s.start >= 86400 || typeof s.text !== 'string' || typeof s.speaker !== 'string') continue;
    const time = new Date(s.start * 1000).toISOString().slice(11, 19);
    if (!byTime.has(time)) byTime.set(time, []);
    byTime.get(time).push({i: index, text: clean(s.text), rawText: clean(s.text), cleanText: typeof s.cleanText === 'string' ? clean(s.cleanText) : '', speaker: evidenceName(s), speakerTrust: s.speakerTrust});
  }
  let section;
  for (const line of report.split(/\r?\n/)) {
    if (line.startsWith('#')) {
      section = line === '## What happened' ? 'summary' : line === '## Explicit follow-through (owner is the quoted speaker)' ? 'actions' : null;
      continue;
    }
    if (!section || result[section].length >= limits[section] || !line.startsWith('- ') || line.length > 2200) continue;
    const action = section === 'actions';
    if (action && !line.endsWith(actionSuffix)) continue;
    const entry = line.slice(2, action ? -actionSuffix.length : undefined);
    // The writer escapes all participant-provided brackets. The timestamp is
    // the only raw [hh:mm:ss] token and always denotes a turn's *start*.
    const m = /^(?:(.+) )?\[(\d\d:\d\d:\d\d)\] (.+)”$/u.exec(entry);
    if (!m || (action ? !!m[1] : !m[1])) continue;
    const finding = unescape(m[1] || ''), clue = unescape(m[3]);
    const matches = [];
    for (const row of byTime.get(m[2]) || []) {
      const prefix = `${row.speaker}: “`;
      if (!clue.startsWith(prefix)) continue;
      const quote = clue.slice(prefix.length);
      if (quote.length < 5 || quote.length > 350 || (!row.text.includes(quote) && !(row.cleanText && row.cleanText.includes(quote)))) continue;
      matches.push({row: row.cleanText && row.cleanText.includes(quote) && !row.text.includes(quote) ? {...row, text: row.cleanText} : row, quote});
    }
    // Whole-second timestamps alone cannot disambiguate overlapping turns.
    if (matches.length !== 1) continue;
    const [{row, quote}] = matches;
    const text = action ? quote : finding;
    // Reuse the review producer's own checks on quote, finding and action owner.
    if (!audited([{kind: action ? 'action' : 'summary', evidence: row.i, finding: text, quote}], [row]).length) continue;
    if (!result[section].some(n => n.index === row.i && n.text === text)) result[section].push({text, index: row.i});
  }
  return result;
}
