import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {readReviewNotes} from '../lib/review-notes.mjs';

const summary = '## What happened';
const actions = '## Explicit follow-through (owner is the quoted speaker)';
const suffix = ' (speaker’s own words; no inferred deadline)';
const none = {summary: [], actions: []};
const row = (start, speaker, text, more = {}) => ({start, end: start + 1, speaker, text, ...more});
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crisp-review-notes-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'review.md');
  const put = (...lines) => fs.writeFile(file, lines.join('\n') + '\n');
  return {dir, file, put};
}

test('reads only report items and returns the original zero-based indices, not chronological rank', async t => {
  const {dir, put} = await fixture(t);
  const rows = [row(3.9, 'Jo', 'I will call Sue.'), row(1.7, 'Al_N', 'The <name>   is\n`T`.'), row(1.3, 'Jo', 'The <name> is `T`.')];
  const clue = '[00:00:01] Al\\_N: “The \\<name\\> is \\`T\\`.”';
  await put('# How did it go? Example', summary, `- Read \\<label\\> as \\*text\\*. ${clue}`, '## What Me did well', `- Ignore coaching. ${clue}`, actions,
    `- [00:00:03] Jo: “I will call Sue.”${suffix}`, '## Listening bookmarks (not an assessment)', `- ${clue}`);
  assert.deepEqual(await readReviewNotes(dir, rows), {
    summary: [{text: 'Read <label> as *text*.', index: 1}], actions: [{text: 'I will call Sue.', index: 0}]
  });
});

test('rejects missing evidence, wrong start, wrong owner, ambiguity and stale or partial quotes', async t => {
  const {dir, put} = await fixture(t);
  const rows = [row(2.1, 'Sam', 'Some shared words. Extra detail.'), row(2.9, 'Sam', 'Some shared words.')];
  await put(summary, '- A decision without evidence.', '- Bad time. [00:00:03] Sam: “Extra detail.”', '- Wrong person. [00:00:02] Kim: “Extra detail.”',
    '- Ambiguous. [00:00:02] Sam: “Some shared words.”', '- No verbatim quote. [00:00:02] Sam: “Some extra detail.”',
    '- Trivial. [00:00:02] Sam: “Ext”', '- Correct turn. [00:00:02] Sam: “Extra detail.”', '- Correct turn. [00:00:02] Sam: “Extra detail.”');
  assert.deepEqual(await readReviewNotes(dir, rows), {summary: [{index: 0, text: 'Correct turn.'}], actions: []});
});

test('preserves provisional display labels in matching but never creates action owners from them', async t => {
  const {dir, put} = await fixture(t);
  const rows = [row(0, 'Me', 'I will call Sue.', {speakerSource:'voice-match', speakerTrust:'estimated'}),
    row(0, 'Jo', 'I will call Sue.', {speakerSource:'voice-match', speakerTrust:'estimated'}),
    row(0, 'Remote', 'I will call Sue.'), row(0, 'Lou', 'We should call Sue.'), row(0, 'Kai', 'I will call Sue.')];
  const action = (name, quote) => `- [00:00:00] ${name}: “${quote}”${suffix}`;
  await put(summary, '- Possible self reference. [00:00:00] Possible Me (unconfirmed): “I will call Sue.”', actions,
    action('Possible Me (unconfirmed)', 'I will call Sue.'), action('Jo (suggested)', 'I will call Sue.'), action('Remote', 'I will call Sue.'),
    action('Lou', 'We should call Sue.'), '- Kai must call tomorrow. [00:00:00] Kai: “I will call Sue.”' + suffix, action('Kai', 'I will call Sue.'));
  assert.deepEqual(await readReviewNotes(dir, rows), {summary: [{text:'Possible self reference.', index:0}], actions:[{text:'I will call Sue.', index:4}]});
});

test('missing, fallback, external links, and alternate report files cannot create notes', async t => {
  const {dir, put, file} = await fixture(t);
  const rows = [row(0, 'Jo', 'I will call Sue.')];
  const external = await fixture(t);
  await external.put(summary, '- Otherwise valid. [00:00:00] Jo: “I will call Sue.”');
  await fs.copyFile(external.file, path.join(dir, 'gbrain.md'));
  assert.deepEqual(await readReviewNotes(dir, rows), none);
  await put('# How did it go? Example', 'No local model used. No AI conclusions.', summary, 'No quote-verified item available.', actions,
    `- [See another report](file://${external.file})`, '## Listening bookmarks (not an assessment)', '- [00:00:00] Jo: “I will call Sue.”');
  assert.deepEqual(await readReviewNotes(dir, rows), none);
  await fs.unlink(file);
  await fs.symlink(external.file, file);
  assert.deepEqual(await readReviewNotes(dir, rows), none);
  await fs.unlink(file);
  await fs.link(external.file, file);
  assert.deepEqual(await readReviewNotes(dir, rows), none);
  await fs.unlink(file);
  const redirect = path.join(dir, 'redirect');
  await fs.symlink(external.dir, redirect);
  assert.deepEqual(await readReviewNotes(redirect, rows), none);
});

test('zero-window reports fail closed even with stale bullets; processed windows remain usable', async t => {
  const {dir, put} = await fixture(t);
  const rows = [row(0, 'Jo', 'I will call Sue.')];
  const bullet = '- [00:00:00] Jo: “I will call Sue.”' + suffix;
  for (const status of ['No local model used. No AI conclusions.', 'Local review unavailable or incomplete (0/2 windows processed); no remote fallback. No AI conclusions.']) {
    await put('# How did it go? Example', '', status, '', actions, '', bullet);
    assert.deepEqual(await readReviewNotes(dir, rows), none);
  }
  await put('# How did it go? Example', '', 'Local review unavailable or incomplete (1/2 windows processed); no remote fallback. Items below cover only processed windows.', '', actions, '', bullet);
  assert.deepEqual(await readReviewNotes(dir, rows), {summary:[], actions:[{text:'I will call Sue.', index:0}]});
});

test('caps verified distinct notes at the report limits', async t => {
  const {dir, put} = await fixture(t);
  const rows = Array.from({length: 12}, (_, i) => row(i, 'Jo', `I will check item ${i}.`));
  const clue = (r, i) => `[00:00:${String(i).padStart(2, '0')}] Jo: “${r.text}”`;
  await put(summary, ...rows.map((r,i) => `- Check ${i}. ${clue(r,i)}`), actions, ...rows.map((r,i) => `- ${clue(r,i)}${suffix}`));
  const notes = await readReviewNotes(dir, rows);
  assert.deepEqual(notes.summary.map(n=>n.index), [0,1,2,3,4,5,6,7]);
  assert.deepEqual(notes.actions.map(n=>n.index), [0,1,2,3,4,5]);
});
