import fs, { constants as F } from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 1024 * 1024;

// Check path components as part of opening, not via a realpath check followed
// by an open that could follow a newly substituted ancestor. Fail closed on
// platforms without one of these mechanisms.
function openReport(dir) {
  const file = path.resolve(dir, 'review.md');
  if (process.platform === 'darwin') {
    // Darwin <sys/fcntl.h>: O_NOFOLLOW_ANY (incompatible with O_NOFOLLOW).
    return fs.openSync(file, F.O_RDONLY | F.O_NONBLOCK | 0x20000000);
  }
  if (process.platform !== 'linux') throw Error('Unsupported filesystem');
  const directory = F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW;
  let parent = fs.openSync('/', directory);
  try {
    for (const component of path.dirname(file).split('/').filter(Boolean)) {
      const next = fs.openSync(`/proc/self/fd/${parent}/${component}`, directory);
      fs.closeSync(parent);
      parent = next;
    }
    return fs.openSync(`/proc/self/fd/${parent}/review.md`, F.O_RDONLY | F.O_NONBLOCK | F.O_NOFOLLOW);
  } finally { fs.closeSync(parent); }
}

export function readPlayerReport(dir) {
  if (typeof dir !== 'string' || !dir || dir.split(path.sep).includes('..')) return '';
  let fd;
  try {
    fd = openReport(dir);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > MAX_BYTES) return '';
    // Do not chase a growing file to EOF. Inspect the same descriptor again
    // before returning, including the link count, in case the report changed.
    const bytes = Buffer.alloc(st.size);
    for (let pos = 0; pos < bytes.length;) {
      const n = fs.readSync(fd, bytes, pos, bytes.length - pos, pos);
      if (!n) return '';
      pos += n;
    }
    const end = fs.fstatSync(fd);
    if (end.nlink !== 1 || end.size !== st.size || end.ctimeMs !== st.ctimeMs) return '';
    return bytes.toString('utf8');
  } catch { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

// Copied into the offline player by function.toString(). The grammar has no
// link, HTML, attribute, or URL sink; text never goes through an HTML parser.
export function renderReport(root, source) {
  const doc = root.ownerDocument;
  root.replaceChildren();
  if (typeof source !== 'string' || !source) return;
  const fragment = doc.createDocumentFragment();
  // Punctuation-heavy input should cost at most a bounded number of DOM nodes
  // and tokens. Preserve the entire report verbatim if it exceeds the budget.
  const tooComplex = {};
  let budget = 32_000;
  function spend() { if (--budget < 0) throw tooComplex; }
  function element(parent, tag) {
    spend();
    const node = doc.createElement(tag);
    parent.appendChild(node);
    return node;
  }
  function text(parent, value) {
    if (value) { spend(); parent.appendChild(doc.createTextNode(value)); }
  }

  function inline(parent, s) {
    // Index matching backtick runs once. Code contents (including escapes and
    // emphasis markers) are literal, not recursively parsed.
    const nextTick = new Map(), lastTick = new Map();
    for (const m of s.matchAll(/`+/g)) {
      spend();
      const length = m[0].length;
      if (lastTick.has(length)) nextTick.set(lastTick.get(length), m.index);
      lastTick.set(length, m.index);
    }
    // Raw tags and ordinary inline link/image syntax remain visible as typed.
    const scan = /\\([!-/:-@\[-`{-~])|<[^<>\n]*>|!?\[[^\[\]\\\n]*\]\([^()\n]*\)|`+|\*+|_+/g;
    const tokens = [], opens = [];
    for (let m; (m = scan.exec(s));) {
      spend();
      const mark = m[0], start = m.index;
      const token = { start, end: scan.lastIndex, literal: mark };
      if (m[1]) token.literal = m[1];
      else if (mark[0] === '`' && nextTick.has(start)) {
        const stop = nextTick.get(start);
        token.code = s.slice(token.end, stop);
        token.end = scan.lastIndex = stop + mark.length;
      } else if ((mark[0] === '*' || mark[0] === '_') && mark.length <= 2) {
        const before = s[start-1] || '', after = s[token.end] || '';
        const word = c => /[\p{L}\p{N}]/u.test(c);
        if (!(mark[0] === '_' && word(before) && word(after))) {
          if (before && !/\s/.test(before) && opens.at(-1)?.literal === mark) {
            opens.pop().open = mark.length === 2 ? 'strong' : 'em';
            token.close = true;
          } else if (after && !/\s/.test(after)) opens.push(token);
        }
      }
      tokens.push(token);
    }
    const parents = [parent];
    let at = 0;
    for (const t of tokens) {
      const current = parents.at(-1);
      text(current, s.slice(at, t.start));
      if (t.open) parents.push(element(current, t.open));
      else if (t.close) parents.pop();
      else if (t.code !== undefined) text(element(current, 'code'), t.code);
      else text(current, t.literal);
      at = t.end;
    }
    text(parents.at(-1), s.slice(at));
  }

  function blocks(parent, lines, depth) {
    let list, listTag, paragraph;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) { list = paragraph = null; continue; }
      const item = /^ {0,3}(?:([-+*])|\d{1,9}[.)])[ \t]+(.*)$/.exec(line);
      if (item) {
        paragraph = null;
        const tag = item[1] ? 'ul' : 'ol';
        if (!list || listTag !== tag) { list = element(parent, tag); listTag = tag; }
        inline(element(list, 'li'), item[2]);
        continue;
      }
      list = null;
      const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(line);
      if (heading) {
        paragraph = null;
        inline(element(parent, 'h' + heading[1].length), heading[2] || '');
        continue;
      }
      const quote = /^ {0,3}>[ \t]?/;
      if (depth < 8 && quote.test(line)) {
        paragraph = null;
        const quoted = [line.replace(quote, '')];
        while (i+1 < lines.length && quote.test(lines[i+1])) quoted.push(lines[++i].replace(quote, ''));
        blocks(element(parent, 'blockquote'), quoted, depth+1);
        continue;
      }
      if (!paragraph) paragraph = element(parent, 'p');
      else text(paragraph, '\n');
      inline(paragraph, line);
    }
  }
  try {
    blocks(fragment, source.split(/\r\n?|\n/), 0);
    root.appendChild(fragment);
  } catch (e) {
    if (e !== tooComplex) throw e;
    root.appendChild(doc.createTextNode(source));
  }
}
