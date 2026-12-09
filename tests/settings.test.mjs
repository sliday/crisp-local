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

const { readSettings, writeSettings, settingsPath } = await import('../lib/settings.mjs');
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

test('settings default to autoIngest=false, round-trip atomically with 0600, and reject symlinks/extra keys', async () => {
  assert.deepEqual(await readSettings(), { autoIngest: false });
  assert.deepEqual(await writeSettings({ autoIngest: true }), { autoIngest: true });
  assert.deepEqual(await readSettings(), { autoIngest: true });
  const st = await fs.stat(settingsPath());
  assert.equal(st.mode & 0o777, 0o600);

  await assert.rejects(() => writeSettings({ autoIngest: 'yes' }));
  await assert.rejects(() => writeSettings({ autoIngest: true, extra: 1 }));

  const outside = path.join(tmp, 'outside.json');
  await fs.writeFile(outside, JSON.stringify({ autoIngest: true }), { mode: 0o600 });
  await fs.unlink(settingsPath());
  await fs.symlink(outside, settingsPath());
  assert.deepEqual(await readSettings(), { autoIngest: false });
  await assert.rejects(() => writeSettings({ autoIngest: false }));
});

test('native bridge set-settings is origin-gated, strict-schema, and reflected in library response', async () => {
  assert.deepEqual(await send({ op: 'library' }), { items: [], autoIngest: false });
  assert.deepEqual(await send({ op: 'set-settings', autoIngest: true }), { ok: true, autoIngest: true });
  assert.deepEqual(await send({ op: 'library' }), { items: [], autoIngest: true });
  assert.deepEqual(await send({ op: 'set-settings', autoIngest: false }), { ok: true, autoIngest: false });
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
