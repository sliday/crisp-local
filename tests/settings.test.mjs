import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crisp-settings-'));
process.env.CRISP_HOME = path.join(tmp, 'home');
after(() => fs.rm(tmp, { recursive: true, force: true }));
beforeEach(() => fs.rm(process.env.CRISP_HOME, { recursive: true, force: true }));

const { readSettings, writeSettings, settingsPath, DEFAULT_SETTINGS } = await import('../lib/settings.mjs');
const { serveNative, encode } = await import('../lib/native-bridge.mjs');

const origin = `chrome-extension://${'a'.repeat(32)}/`;

async function send(req, caller = origin) {
  const replies = [];
  await serveNative({
    expected: origin,
    origin: caller,
    input: Readable.from([encode(req)]),
    output: new Writable({
      write(b, _, done) {
        replies.push(JSON.parse(b.subarray(4)));
        done();
      },
    }),
  });
  return replies[0];
}

test('settings default safely, merge partial patches atomically with 0600, and reject symlinks/invalid fields', async () => {
  assert.deepEqual(await readSettings(), DEFAULT_SETTINGS);
  const s1 = await writeSettings({ autoIngest: true });
  assert.equal(s1.autoIngest, true);
  assert.equal(s1.asrEngine, 'parakeet');

  const s2 = await writeSettings({
    asrEngine: 'whisper',
    whisperModel: 'ggml-large-v3-turbo.bin',
    cleanupModel: 'gemma4:e4b-mlx',
    reviewModel: 'qwen4:35b-a3b-nvfp4',
    cleanupPrompt: 'Preserve GuardDuty and CoreAudio names.',
  });
  assert.equal(s2.autoIngest, true); // preserved across partial patch
  assert.equal(s2.asrEngine, 'whisper');
  assert.equal(s2.whisperModel, 'ggml-large-v3-turbo.bin');
  assert.equal(s2.cleanupModel, 'gemma4:e4b-mlx');
  assert.equal(s2.reviewModel, 'qwen4:35b-a3b-nvfp4');
  assert.equal(s2.cleanupPrompt, 'Preserve GuardDuty and CoreAudio names.');
  assert.deepEqual(await readSettings(), s2);

  const st = await fs.stat(settingsPath());
  assert.equal(st.mode & 0o777, 0o600);

  await assert.rejects(() => writeSettings({ autoIngest: 'yes' }));
  await assert.rejects(() => writeSettings({ autoIngest: true, extra: 1 }));
  await assert.rejects(() => writeSettings({ asrEngine: 'cloud-api' }));
  await assert.rejects(() => writeSettings({ whisperModel: '../evil.bin' }));
  await assert.rejects(() => writeSettings({ cleanupModel: 'openai:cloud' }));
  await assert.rejects(() => writeSettings({ reviewModel: 'openai:cloud' }));
  await assert.rejects(() => writeSettings({ cleanupPrompt: 'x'.repeat(2001) }));

  const outside = path.join(tmp, 'outside.json');
  await fs.writeFile(outside, JSON.stringify({ autoIngest: true }), { mode: 0o600 });
  await fs.unlink(settingsPath());
  await fs.symlink(outside, settingsPath());
  assert.deepEqual(await readSettings(), DEFAULT_SETTINGS);
  await assert.rejects(() => writeSettings({ autoIngest: false }));
});

test('native bridge set-settings is origin-gated, strict-schema, and reflected in library response', async () => {
  const lib0 = await send({ op: 'library' });
  assert.deepEqual(lib0.items, []);
  assert.equal(lib0.autoIngest, false);
  assert.deepEqual(lib0.settings, DEFAULT_SETTINGS);
  assert.equal(typeof lib0.models?.defaultCleanupPrompt, 'string');

  const set1 = await send({
    op: 'set-settings',
    autoIngest: true,
    cleanupModel: 'qwen4:35b-a3b-nvfp4',
  });
  assert.equal(set1.ok, true);
  assert.equal(set1.autoIngest, true);
  assert.equal(set1.cleanupModel, 'qwen4:35b-a3b-nvfp4');

  const lib1 = await send({ op: 'library' });
  assert.equal(lib1.autoIngest, true);
  assert.equal(lib1.settings.cleanupModel, 'qwen4:35b-a3b-nvfp4');

  assert.deepEqual(await send({ op: 'set-settings', autoIngest: true }, origin + 'x'), {
    error: 'Extension origin denied.',
  });
  assert.deepEqual(await send({ op: 'set-settings', autoIngest: 'true' }), {
    error: 'Unsupported native request.',
  });
  assert.deepEqual(await send({ op: 'set-settings', autoIngest: true, extra: 1 }), {
    error: 'Unsupported native request.',
  });
});
