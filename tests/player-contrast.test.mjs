// Text of the review page stays readable in light and dark mode: at least 4.5 to 1 (WCAG AA).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { styles } from '../lib/player-layout.mjs';

const colors = text => Object.fromEntries([...text.matchAll(/--([\w-]+):(#[0-9a-f]{6})\b/g)].map(m => [m[1], m[2]]));
const light = colors(/:root \{([^}]*)\}/.exec(styles)[1]);
const dark = { ...light, ...colors(/prefers-color-scheme:dark\) \{\s*:root \{([^}]*)\}/.exec(styles)[1]) };
const luminance = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test('text colours have enough contrast', () => {
  assert.equal(Math.round(contrast('#ffffff', '#000000')), 21);
  for (const [mode, c] of Object.entries({ light, dark })) {
    for (const [text, ground] of [['ink', 'bg'], ['ink', 'surface'], ['ink', 'playing-bg'], ['muted', 'bg'], ['muted', 'surface'], ['muted', 'surface-2'], ['muted', 'playing-bg'],
      ['accent', 'surface'], ['accent', 'ok-bg'], ['button-ink', 'button'], ['warn', 'warn-bg']]) {
      assert.ok(c[text] && c[ground], `${text} or ${ground} is missing`);
      const ratio = contrast(c[text], c[ground]);
      assert.ok(ratio >= 4.5, `${mode}: ${text} on ${ground} has only ${ratio.toFixed(1)}`);
    }
  }
});
