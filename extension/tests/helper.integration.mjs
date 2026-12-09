// Optional localhost transport integration. No browser, microphone, real meeting,
// paid service, ASR or brain writes. Generates two test tones with ffmpeg.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { deliver } from "../delivery.js";
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "crisp-wire-test-"));
process.env.CRISP_HOME = temp;
let helper;
try {
  const store = await import("../../lib/store.mjs");
  const { listen } = await import("../../lib/host.mjs");
  helper = await listen({ port: 0 });
  const token = await store.init(),
    origin = "chrome-extension://" + "a".repeat(32),
    base = "http://127.0.0.1:" + helper.address().port;
  const api = async (endpoint, method, payload, json) => {
    const r = await fetch(base + endpoint, {
      method,
      headers: {
        Origin: origin,
        Authorization: "Bearer " + token,
        "Content-Type": json ? "application/json" : "audio/webm",
      },
      body: json ? JSON.stringify(payload) : payload,
    });
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), origin);
    assert.ok(r.ok, `${method} ${endpoint}: HTTP ${r.status}`);
    return r.json();
  };
  const { id } = await api(
      "/sessions",
      "POST",
      { title: "deterministic two-tone fixture" },
      true,
    ),
    q = [],
    audio = {};
  for (const [track, hz] of [
    ["me", 440],
    ["remote", 880],
  ]) {
    const b = execFileSync(process.env.FFMPEG || "ffmpeg", [
      "-hide_banner",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${hz}:duration=2`,
      "-c:a",
      "libopus",
      "-f",
      "webm",
      "pipe:1",
    ]);
    audio[track] = b;
    const i = Math.floor(b.length / 2);
    for (const [seq, bytes] of [b.subarray(0, i), b.subarray(i)].entries())
      q.push({ id, track, seq, blob: new Blob([bytes]) });
  }
  let lose = true,
    deleted = false;
  const s = {
    id,
    state: "ready",
    counts: { me: 2, remote: 2 },
    micWindows: [[0, 1.9]],
  };
  const io = {
    firstChunk: () => q[0],
    ack: (k) => {
      assert.deepEqual(k, [q[0].id, q[0].track, q[0].seq]);
      q.shift();
    },
    removeSession: () => {
      deleted = true;
    },
    api: async (...a) => {
      await api(...a);
      if (lose) {
        lose = false;
        throw Error("response lost after receiver accepted bytes");
      }
    },
  };
  await assert.rejects(deliver(s, io));
  assert.equal(q.length, 4);
  await deliver(s, io);
  assert.ok(deleted);
  const m = await store.meta(id);
  assert.equal(m.state, "queued");
  assert.deepEqual(m.micWindows, s.micWindows);
  for (const track of Object.keys(audio)) {
    const name = path.join(store.dir(id), track + ".webm");
    assert.deepEqual(await fs.readFile(name), audio[track]);
    execFileSync(process.env.FFMPEG || "ffmpeg", [
      "-hide_banner",
      "-v",
      "error",
      "-i",
      name,
      "-f",
      "null",
      "-",
    ]);
  }
  console.log(
    "PASS real localhost helper: extension delimiter/sequence, lost ack + exact replay, CORS, two byte-identical decodable WebM tracks, mic windows, queued state.",
  );
} finally {
  if (helper) await new Promise((r) => helper.close(r));
  await fs.rm(temp, { recursive: true, force: true });
}
