import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleanTranscript, mergeCleanedBatch, suggestTitle } from '../lib/cleanup.mjs';
import { makePlayer } from '../lib/player.mjs';

test('mergeCleanedBatch preserves verbatim text, maps ids strictly, and rejects runaway or empty hallucinations', () => {
  const batch = [
    { id: 1, seg: { start: 0, end: 2, speaker: 'Me', text: 'uh we checked war duty alerts today' } },
    { id: 2, seg: { start: 2, end: 4, speaker: 'Remote', text: 'looks good to ship on friday afternoon' } },
    { id: 3, seg: { start: 4, end: 6, speaker: 'Me', text: 'okay' } },
  ];
  const { merged, cleanedCount } = mergeCleanedBatch(batch, [
    { id: 1, text: 'We checked GuardDuty alerts today.' },
    { id: 2, text: 'x'.repeat(500) }, // runaway hallucination rejected
    { id: 3, text: '   ' }, // empty rejected
  ]);
  assert.equal(cleanedCount, 1);
  assert.equal(merged[0].text, 'uh we checked war duty alerts today');
  assert.equal(merged[0].cleanText, 'We checked GuardDuty alerts today.');
  assert.equal(merged[1].cleanText, undefined);
  assert.equal(merged[2].cleanText, undefined);
});

test('cleanTranscript batches turns, keeps raw evidence on batch failure, and never mutates timestamps or speakers', async () => {
  const segs = [
    { start: 0, end: 1.5, speaker: 'Me', text: 'um hello team', track: 'me' },
    { start: 1.5, end: 3.0, speaker: 'Remote', text: 'hi lets check core audio', track: 'remote' },
    { start: 3.0, end: 5.0, speaker: 'Me', text: 'sounds great', track: 'me' },
  ];
  let call = 0;
  const res = await cleanTranscript(segs, {
    model: 'gemma4:e4b-mlx',
    prompt: 'Fix CoreAudio capitalization.',
    batchSize: 2,
    verify: false,
    chat: async () => {
      call++;
      if (call === 2) throw Error('Simulated timeout on second batch');
      return {
        message: {
          content: JSON.stringify({
            items: [
              { id: 1, text: 'Hello team.' },
              { id: 2, text: "Hi, let's check CoreAudio." },
            ],
          }),
        },
      };
    },
  });
  assert.equal(res.batchesTotal, 2);
  assert.equal(res.batchesOk, 1);
  assert.equal(res.cleanedCount, 2);
  assert.equal(res.segments.length, 3);
  assert.equal(res.segments[0].text, 'um hello team');
  assert.equal(res.segments[0].cleanText, 'Hello team.');
  assert.equal(res.segments[1].cleanText, "Hi, let's check CoreAudio.");
  assert.equal(res.segments[2].text, 'sounds great');
  assert.equal(res.segments[2].cleanText, undefined);
});

test('player embeds both verbatim ASR text and cleanText with Cleaned/Original toggle controls', async t => {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'crisp-clean-player-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = '11111111-2222-4333-8444-555555555555';
  await makePlayer(
    dir,
    { id, title: 'Cleanup test', createdAt: '2026-12-09T10:00:00.000Z', cleanupModel: 'gemma4:e4b-mlx' },
    [
      {
        start: 0,
        end: 2,
        text: 'uh we checked war duty',
        cleanText: 'We checked GuardDuty.',
        speaker: 'Me',
        track: 'me',
        speakerSource: 'own-mic',
      },
    ],
  );
  const html = await fs.readFile(path.join(dir, 'player.html'), 'utf8');
  assert.match(html, /id="text-mode"/);
  assert.match(html, /id="view-cleaned"/);
  assert.match(html, /id="view-original"/);
  assert.match(html, /"text":"uh we checked war duty"/);
  assert.match(html, /"cleanText":"We checked GuardDuty\."/);
  assert.match(html, /"cleanupModel":"gemma4:e4b-mlx"/);
});

test('suggestTitle samples across long calls, passes real participants + summary, and rejects generic/code-only fallbacks', async () => {
  const segs = Array.from({ length: 80 }, (_, i) => ({
    start: i * 5,
    end: i * 5 + 4,
    speaker: i % 2 === 0 ? 'Me' : 'Alex',
    text: i === 0
      ? 'Hey Alex, ready to review the Q3 migration timeline?'
      : i >= 38 && i <= 42
        ? 'The database cutover window is Friday evening with full backups.'
        : i === 79
          ? 'Great, Alex will run the final dry run on Thursday.'
          : `Turn ${i} details about schema validation.`,
  }));
  let seenUserPrompt = '';
  const ok = await suggestTitle(segs, {
    model: 'gemma4:e4b-mlx',
    reviewSummary: 'Summary: Q3 database cutover and backup verification with Alex.',
    verify: false,
    chat: async req => {
      seenUserPrompt = req.messages[1].content;
      return { message: { content: JSON.stringify({ title: '"Q3 Database Migration with Alex."' }) } };
    },
  });
  assert.equal(ok, 'Q3 Database Migration with Alex');
  assert.match(seenUserPrompt, /Known participants: Alex/);
  assert.doesNotMatch(seenUserPrompt, /Known participants:.*\bMe\b/);
  assert.match(seenUserPrompt, /Meeting summary:/);
  assert.match(seenUserPrompt, /Friday evening with full backups/);
  assert.match(seenUserPrompt, /final dry run on Thursday/);

  const empty = await suggestTitle([], {
    model: 'gemma4:e4b-mlx',
    verify: false,
    chat: async () => { throw Error('should not call chat on empty transcript'); },
  });
  assert.equal(empty, '');

  const bad = await suggestTitle(segs, {
    model: 'gemma4:e4b-mlx',
    verify: false,
    chat: async () => ({ message: { content: JSON.stringify({ title: 'Meet abc-defg-hij' }) } }),
  });
  assert.equal(bad, '');
});
