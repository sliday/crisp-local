import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { audited, localWeights, load } from "./review.mjs";
import { verifyHandoff } from "./brain.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
function fixture(t, source = "meet") {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), "crisp-review-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (key, o) =>
    fs.writeFileSync(path.join(dir, key), JSON.stringify(o));
  let meta = {
    id: "fixture",
    title: "Привет #1",
    source,
    createdAt: "2026-03-19T13:02:52Z",
  };
  put("session.json", meta);
  let data = [
    { speaker: "Me", text: "When should we talk?", start: 0, end: 2 },
    { speaker: "Remote", text: "I will call Jane.", start: 2, end: 5 },
    { speaker: "Unknown", text: "Yes, I agree.", start: 3, end: 6 },
    { speaker: "Alex", text: "I will call Max.", start: 6, end: 8 },
  ];
  put("transcript.json", data);
  return { dir, put, data, meta };
}
const ev = (kind, evidence, quote) => ({
  kind,
  evidence,
  quote,
  finding: "The finding.",
  next: "Ask a specific question.",
});
test("requires exact source + self speaker for critique; rejects unnamed remote as action owner", () => {
  const group = [
    { i: 1, speaker: "Me", text: "I will call Jane." },
    { i: 2, speaker: "Remote", text: "I will make a call." },
    { i: 3, speaker: "Alex", text: "I will call Max." },
  ];
  const out = audited(
    [
      ev("strength", 2, "I will make a call."),
      ev("improve", 1, "Wrong quote"),
      ev("summary", 3, "I will call Max."),
      ev("action", 2, "I will make a call."),
      ev("action", 3, "I will call Max."),
      ev("action", 1, "call Jane."),
      ev("improve", 1, "I will call Jane."),
    ],
    group,
  );
  assert.deepEqual(
    out.map((x) => x.kind),
    ["summary", "action", "improve"],
  );
});
test("unknown aliases normalized; imported names preserved only for tagged source", (t) => {
  const { dir, meta, put } = fixture(t);
  assert.equal(load(dir).rows.at(-1).speaker, "Unknown");
  put("session.json", { ...meta, source: "transcript-import" });
  assert.equal(load(dir).rows.at(-1).speaker, "Alex");
});
test("no cloud model references, missing weights fail before any meeting text is sent", (t) => {
  const { dir } = fixture(t);
  for (const n of [
    "model:cloud",
    "https://test:bad",
    "../keys",
    "gemma4:e4b-mlx",
  ])
    assert.throws(() => localWeights(n, dir));
});
test("offline reports, hash stability across state updates, tamper detection", (t) => {
  const { dir, put, meta, data } = fixture(t);
  const run = () => {
    const r = spawnSync(process.execPath, [path.join(here, "process"), dir], {
      env: { ...process.env, CRISP_REVIEW_OFF: "1" },
    });
    assert.equal(r.status, 0, r.stderr?.toString());
  };
  run();
  const a = verifyHandoff(dir),
    review = fs.readFileSync(path.join(dir, "review.md"), "utf8");
  assert.match(review, /No local model used/);
  assert.match(review, /short question/i);
  assert.match(a.page, /file:\/\//);
  assert.equal(fs.statSync(path.join(dir, "gbrain.md")).mode & 0o777, 0o600);
  put("session.json", { ...meta, state: "reviewed", error: null });
  run();
  assert.deepEqual(verifyHandoff(dir).m, a.m);
  put("transcript.json", data.slice(1));
  assert.throws(() => verifyHandoff(dir));
  put("transcript.json", data);
  fs.appendFileSync(path.join(dir, "gbrain.md"), "changed");
  assert.throws(() => verifyHandoff(dir));
});
test("no coaching from mixed channel only and raw links escaped", (t) => {
  let { dir, put } = fixture(t);
  put("transcript.json", [
    { speaker: "Unknown", text: "[[outside]] # Header", start: 3, end: 5 },
  ]);
  const r = spawnSync(process.execPath, [path.join(here, "process"), dir], {
    env: { ...process.env, CRISP_REVIEW_OFF: "1" },
  });
  assert.equal(r.status, 0);
  const a = verifyHandoff(dir);
  assert.doesNotMatch(a.page, /## Two moments/);
  assert.doesNotMatch(a.page, /\[\[outside\]\]/);
  assert.match(a.page, /No quote-verified item/);
});
test('recognized name is provisional; an estimated self voice never becomes self evidence',t=>{const {dir,put}=fixture(t);put('transcript.json',[{speaker:'Me',speakerSource:'voice-match',speakerTrust:'estimated',text:'Potential speaker.',start:0,end:4},{speaker:'Alex',speakerSource:'voice-match',speakerTrust:'estimated',text:'I will call Jane.',start:5,end:7},{speaker:'Me',speakerSource:'user-confirmed',speakerTrust:'confirmed',text:'I will call Jane.',start:8,end:11}]);const {rows}=load(dir);assert.equal(rows[0].speaker,'Possible Me (unconfirmed)');assert.equal(rows[1].speaker,'Alex (suggested)');assert.equal(rows[2].speaker,'Me');assert.deepEqual(audited([ev('strength',1,'Potential speaker.'),ev('action',2,'I will call Jane.'),ev('strength',3,'I will call Jane.')],rows).map(v=>v.r.i),[3]);});
