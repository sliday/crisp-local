import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makePlayer } from '../lib/player.mjs';

test('generated player keeps strict CSP, parser anchor contract, tabbed notes, docked timeline player, and command copy controls', async t => {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'crisp-player-ui-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = '11111111-2222-4333-8444-555555555555';
  await fs.writeFile(path.join(dir, 'remote.webm'), Buffer.alloc(16));
  await makePlayer(
    dir,
    { id, title: 'Meet abc-defg-hij 2026-12-08T17:09:34.915Z', createdAt: '2026-12-08T17:09:34.915Z', counts: { remote: 1 } },
    [{ start: 0, end: 2.5, text: 'Hello team.', speaker: 'Speaker 1', track: 'remote', speakerId: 'remote-01', speakerSource: 'voice-cluster' }],
  );
  const html = await fs.readFile(path.join(dir, 'player.html'), 'utf8');
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; script-src 'nonce-[0-9a-f]{32}'/);
  assert.match(html, /<a class="skip" href="#reading-heading">/);
  assert.match(html, /id="tab-transcript"/);
  assert.match(html, /id="tab-notes"/);
  assert.match(html, /id="dock"/);
  assert.match(html, /id="scrubber"/);
  assert.match(html, /id="pb-toggle"/);
  assert.match(html, /id="pb-speed"/);
  assert.match(html, /id="copy-apply"/);
  assert.match(html, /id="copy-ingest"/);
  const head = /<script nonce="[0-9a-f]{32}">\(function render\(d\)\{/.exec(html);
  assert.ok(head, 'render wrapper must match library search parser');
  const tail = ');</script></html>';
  assert.ok(html.endsWith(tail));
  const split = html.indexOf('})({', head.index + head[0].length);
  assert.ok(split > 0, 'JSON payload delimiter must exist');
  const body = html.slice(split + 3, -tail.length);
  assert.equal(body.includes('<'), false);
  const parsed = JSON.parse(body);
  assert.equal(parsed.id, id);
  assert.equal(parsed.segments.length, 1);
  assert.ok(html.slice(head.index, split).includes("r.id='turn-'+(i+1)"));
});
