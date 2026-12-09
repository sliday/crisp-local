if (process.env.CRISP_RUN_BROWSER_SMOKE !== '1') { console.error('Browser test disabled; use a separate permitted runner.'); process.exit(0); }
// Optional independent browser test: PLAYWRIGHT_PATH=/path/to/playwright-core
// CHROME_BIN=/path/to/test/chromium node tests/journal.browser.cjs
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright-core");
const http = require("node:http"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  assert = require("node:assert/strict");
(async () => {
  const store = await fs.readFile(path.join(__dirname, "../store.js"));
  const srv = http.createServer((q, r) => {
    if (q.url === "/store.js") {
      r.writeHead(200, { "Content-Type": "text/javascript" });
      r.end(store);
    } else r.end("<!doctype html><title>Local store test</title>");
  });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  let b;
  try {
    b = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      headless: true,
    });
    const p = await b.newPage();
    await p.goto("http://127.0.0.1:" + srv.address().port);
    await p.evaluate(async () => {
      const db = await import("/store.js");
      await db.openDB();
      for (const id of ["one", "two"]) {
        const s = { id, state: "writing", counts: { me: 0, remote: 0 } };
        await db.putSession(s);
        await db.append(s, "me", new Blob(["me0"]));
        await db.append(s, "remote", new Blob(["remote0"]));
        await db.append(s, "me", new Blob(["me1"]));
      }
    });
    await p.reload();
    const got = await p.evaluate(async () => {
      const db = await import("/store.js");
      await db.openDB();
      const rows = await db.sessions();
      let chunks = [],
        c;
      while ((c = await db.firstChunk("one"))) {
        chunks.push([c.track, c.seq, await c.blob.text()]);
        await db.ack([c.id, c.track, c.seq]);
      }
      return { rows, chunks, other: (await db.firstChunk("two")).id };
    });
    assert.deepEqual(
      got.rows.map((s) => s.counts),
      [
        { me: 2, remote: 1 },
        { me: 2, remote: 1 },
      ],
    );
    assert.deepEqual(got.chunks, [
      ["me", 0, "me0"],
      ["me", 1, "me1"],
      ["remote", 0, "remote0"],
    ]);
    assert.equal(got.other, "two");
    console.log(
      "PASS: strict IndexedDB survives reload; two-track sequences, session isolation and acknowledgements verified.",
    );
  } finally {
    await b?.close();
    srv.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
