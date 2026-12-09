import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readPlayerReport, renderReport } from '../lib/player-markdown.mjs';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'crisp-player-md-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'session');
  fs.mkdirSync(dir);
  return { base, dir, file: path.join(dir, 'review.md') };
}

test('reads exactly one local report; 1 MiB is inclusive, measured in bytes', t => {
  const { dir, file } = fixture(t);
  fs.writeFileSync(path.join(dir, 'gbrain.md'), 'not the report');
  assert.equal(readPlayerReport(dir), '');
  const limit = 'é'.repeat(512 * 1024);
  fs.writeFileSync(file, limit);
  assert.equal(readPlayerReport(dir), limit);
  fs.appendFileSync(file, 'a');
  assert.equal(readPlayerReport(dir), '');
});

test('rejects redirected reports and symlinks at any directory level', t => {
  const { base, dir, file } = fixture(t);
  const other = path.join(base, 'other.md');
  fs.writeFileSync(other, 'synthetic');
  fs.symlinkSync(other, file);
  assert.equal(readPlayerReport(dir), '');
  fs.unlinkSync(file);
  fs.linkSync(other, file);
  assert.equal(readPlayerReport(dir), '');
  fs.unlinkSync(file);
  fs.writeFileSync(file, 'ordinary');
  fs.symlinkSync(dir, path.join(base, 'linked-session'));
  assert.equal(readPlayerReport(path.join(base, 'linked-session')), '');
  fs.symlinkSync(base, path.join(base, 'linked-root'));
  assert.equal(readPlayerReport(path.join(base, 'linked-root', 'session')), '');
  assert.equal(readPlayerReport(`${base}/linked-session/../session`), '');
  assert.equal(readPlayerReport(dir), 'ordinary');
});

test('non-regular reports and invalid paths fail closed without blocking', t => {
  const { dir, file } = fixture(t);
  fs.mkdirSync(file);
  assert.equal(readPlayerReport(dir), '');
  fs.rmdirSync(file);
  execFileSync('mkfifo', [file]);
  assert.equal(readPlayerReport(dir), '');
  for (const bad of [null, '', {}, '\0', file, path.join(dir, 'absent')]) assert.equal(readPlayerReport(bad), '');
});

// A fresh realm has no module bindings or network APIs. This deliberately
// small DOM rejects non-allowlisted tags, attributes, and HTML parsing APIs.
const compiled = vm.runInNewContext('"use strict"; (' + renderReport.toString() + ')');
function surface() {
  const tags = new Set('h1 h2 h3 h4 h5 h6 p ol ul li em strong code blockquote'.split(' '));
  function node(tag, value) {
    const children = [];
    return Object.freeze({ tag, children, ownerDocument: doc,
      appendChild(n) {
        if (n.tag === '#fragment') children.push(...n.children.splice(0));
        else children.push(n);
        return n;
      },
      replaceChildren() { children.length = 0; },
      get textContent() { return value ?? children.map(c => c.textContent).join(''); }
    });
  }
  const doc = Object.freeze({
    createElement(tag) { assert.ok(tags.has(tag), `unsafe element: ${tag}`); return node(tag); },
    createTextNode(value) { assert.equal(typeof value, 'string'); return node('#text', value); },
    createDocumentFragment() { return node('#fragment'); }
  });
  return node('root');
}
const elements = n => n.children.filter(c => c.tag !== '#text');
const tags = n => elements(n).map(c => c.tag);

test('standalone function renders blocks, emphasis, code and escapes; replaces stale content', () => {
  const root = surface();
  compiled(root, '# Old');
  compiled(root, '# Title\r\n\r\nFirst *note* and **bold**.\nNext _word_ is `a*b`.\n\n1. one\n2. two\n- three\n- four\n> A quote\n> with **strength**\n\n### \\# escapes \\*stay literal\\*');
  assert.deepEqual(tags(root), ['h1','p','ol','ul','blockquote','h3']);
  const [title,p,ol,ul,quote,h3] = root.children;
  assert.equal(title.textContent, 'Title');
  assert.equal(p.textContent, 'First note and bold.\nNext word is a*b.');
  assert.deepEqual(tags(p), ['em','strong','em','code']);
  assert.deepEqual(ol.children.map(x => [x.tag, x.textContent]), [['li','one'],['li','two']]);
  assert.deepEqual(ul.children.map(x => x.textContent), ['three','four']);
  assert.equal(quote.textContent, 'A quote\nwith strength');
  assert.deepEqual(tags(quote.children[0]), ['strong']);
  assert.equal(h3.textContent, '# escapes *stay literal*');
  compiled(root, '');
  assert.deepEqual(root.children, []);
});

test('raw markup, script delimiters, links, images and interpolation stay literal', () => {
  const root = surface();
  const hostile = 'Text </script><script>1</script> <img src="https://example.invalid/a_b_"> ${globalThis.secret} &amp; [go](javascript:void(0)) ![pic](https://example.invalid/a_b_) <https://example.invalid>';
  compiled(root, hostile);
  assert.deepEqual(tags(root), ['p']);
  assert.deepEqual(tags(root.children[0]), []);
  assert.equal(root.textContent, hostile);
});

test('pathological markup degrades to literal text rather than unbounded DOM creation', () => {
  const root = surface(), source = '- **x**\n'.repeat(20_000);
  compiled(root, source);
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0].tag, '#text');
  assert.equal(root.textContent, source);
});

test('offline producer report preserves its real coaching formatting and literal meeting text', t => {
  const { dir } = fixture(t), title = 'Synthetic #1: **not bold** </script>', spoken = 'Check `code`, **stars**, [link](about:blank), and <b>?';
  const put = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  put('session.json', { id: 'markdown-fixture', title, createdAt: '2026-01-01T10:00:00Z' });
  put('transcript.json', [
    { start: 0, end: 2, speaker: 'Me', text: spoken },
    { start: 2, end: 3, speaker: 'Remote', text: 'Yes.' }
  ]);
  execFileSync(process.execPath, [fileURLToPath(new URL('../review/process', import.meta.url)), dir],
    { env: { ...process.env, CRISP_REVIEW_OFF: '1' }, timeout: 10_000 });
  const root = surface();
  compiled(root, readPlayerReport(dir));
  assert.equal(root.children[0].tag, 'h1');
  assert.equal(root.children[0].textContent, `How did it go? ${title}`);
  assert.deepEqual(tags(root.children[0]), []);
  assert.match(root.children[1].textContent, /No local model used/);
  const section = root.children.findIndex(x => x.tag === 'h2' && x.textContent === 'Two moments to replay');
  assert.ok(section >= 0);
  const bullets = root.children[section+1];
  assert.equal(bullets.tag, 'ul');
  const item = bullets.children[0];
  assert.deepEqual(tags(item), ['strong']);
  assert.equal(elements(item)[0].textContent, 'Keep the short question.');
  assert.ok(item.textContent.includes(spoken));
});
