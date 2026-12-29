#!/usr/bin/env node
// Ranks notes/qol.tsv by RICE (reach x impact x confidence / effort) and writes notes/QOL.md.
import fs from 'node:fs';
const dir = new URL('.', import.meta.url);
const [head, ...lines] = fs.readFileSync(new URL('qol.tsv', dir), 'utf8').trim().split('\n').map(l => l.split('\t'));
const rows = lines.map(l => Object.fromEntries(head.map((k, i) => [k, l[i]])));
for (const r of rows) {
  r.score = r.reach * r.impact * r.confidence / r.effort;
  if (!Number.isFinite(r.score) || !['done', 'next', 'decide', 'dropped'].includes(r.status) || !r.idea) throw new Error(`Bad row ${r.id}`);
}
if (new Set(rows.map(r => r.id)).size !== rows.length) throw new Error('Duplicate id');
const order = r => ['next', 'decide'].includes(r.status) ? 0 : r.status === 'done' ? 1 : 2;
rows.sort((a, b) => order(a) - order(b) || b.score - a.score || a.id - b.id);
const count = s => rows.filter(r => r.status === s).length;
const text = `# Crisp quality-of-life list

Ranked by RICE: reach (1-10) x impact (0.5-3) x confidence (0-1) / effort (days). The inputs are estimates, not usage data.
Edit \`qol.tsv\`, then run \`node notes/rank-qol.mjs\`. ${rows.length} ideas: ${count('done')} done, ${count('next')} open, ${count('decide')} waiting for a decision, ${count('dropped')} dropped.
Open ideas come first.

| Rank | RICE | Status | Area | Improvement | ID |
|---:|---:|---|---|---|---:|
${rows.map((r, i) => `| ${i + 1} | ${r.score.toFixed(1)} | ${r.status} | ${r.area} | ${r.idea} | ${r.id} |`).join('\n')}
`;
fs.writeFileSync(new URL('QOL.md', dir), text);
console.log(rows.slice(0, 20).map((r, i) => `${i + 1} ${r.score.toFixed(1)} ${r.status} #${r.id} ${r.idea}`).join('\n'), `\n${rows.length}`);
