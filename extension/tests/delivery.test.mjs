import { test } from "node:test";
import assert from "node:assert/strict";
import { deliver } from "../delivery.js";
function fixture(state = "ready") {
  const s = { id: "fixture", counts: { me: 2, remote: 2 }, state },
    cache = new Map(),
    receiver = new Map(),
    calls = [];
  let removed = 0;
  for (const track of ["me", "remote"])
    for (let seq = 0; seq < 2; seq++)
      cache.set([s.id, track, seq].join("/"), {
        id: s.id,
        track,
        seq,
        blob: new Blob([track + "|" + seq]),
      });
  const io = {
    firstChunk: () => cache.values().next().value,
    ack: (key) => cache.delete(key.join("/")),
    removeSession: () => removed++,
    api: async (path, method, payload) => {
      calls.push([method, path]);
      if (method === "PUT") {
        const content = await payload.text();
        if (receiver.has(path)) assert.equal(receiver.get(path), content);
        receiver.set(path, content);
      } else {
        assert.deepEqual(payload, {
          counts: { me: 2, remote: 2 },
          micWindows: [],
        });
        assert.equal(receiver.size, 4);
      }
    },
  };
  return { s, cache, io, receiver, calls, removed: () => removed };
}
test("lost chunk acknowledgement replays the same bytes and only finalizes after all chunks", async () => {
  const f = fixture(),
    ok = f.io.api;
  let fail = true;
  f.io.api = async (...args) => {
    await ok(...args);
    if (fail) {
      fail = false;
      throw Error("lost response");
    }
  };
  await assert.rejects(deliver(f.s, f.io));
  assert.equal(f.cache.size, 4);
  assert.equal(f.removed(), 0);
  assert.equal(await deliver(f.s, f.io), true);
  assert.equal(f.cache.size, 0);
  assert.equal(f.calls[0][1], f.calls[1][1]);
  assert.equal(f.removed(), 1);
});
test("lost finish response leaves journal and replays finish, never audio", async () => {
  const f = fixture(),
    ok = f.io.api;
  let fail = true;
  f.io.api = async (...args) => {
    await ok(...args);
    if (args[1] === "POST" && fail) {
      fail = false;
      throw Error("lost response");
    }
  };
  await assert.rejects(deliver(f.s, f.io));
  assert.equal(f.cache.size, 0);
  assert.equal(f.removed(), 0);
  await deliver(f.s, f.io);
  assert.equal(f.calls.filter((c) => c[0] === "PUT").length, 4);
  assert.equal(f.calls.filter((c) => c[0] === "POST").length, 2);
});
test("interrupted active capture drains but does not publish as complete without recovery", async () => {
  const f = fixture("writing");
  assert.equal(await deliver(f.s, f.io), false);
  assert.equal(f.removed(), 0);
  assert.deepEqual(
    f.calls.map((c) => c[0]),
    Array(4).fill("PUT"),
  );
});
