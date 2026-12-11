// Page-level :has() census (task #25535). A :has() whose subject is html, body, .main-content or .capture-wrapper makes Chrome re-check the whole page whenever
// anything under it is added or changed: with a 1,500-turn chat that was 7.4 s to open at 1280 x1 (style 861 ms). Those rules read has_flags.js attributes instead
// (body[data-deep~="d-…"]). Only a :has() that depends on focus may stay, because has_flags.js cannot see focus; the list below only goes down.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CSS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'coral-go', 'pkg', 'frontend', 'static', 'css');
const ALLOWED = new Set([
    'mobile.css: html.kb-open:has(#xterm-container:focus-within)',
    'touch.css: body:has(#command-input:focus)',
]);
const SUBJECT = /(?:^|[\s,>~+(])((?:html|body|\.main-content|\.capture-wrapper)(?:[.#\[][^\s,{:]*|:(?!has\()[\w-]+(?:\([^()]*\))?)*):has\(/g;
const found = new Map();
for (const f of fs.readdirSync(CSS).filter(f => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(CSS, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(SUBJECT)) {
        let d = 0, i = m.index + m[0].length - 1, j = i;
        for (; j < css.length; j++) { if (css[j] === '(') d++; else if (css[j] === ')' && --d === 0) break; }
        const key = `${f}: ${m[1]}${css.slice(i - 4, j + 1)}`;
        found.set(key, (found.get(key) || 0) + 1);
    }
}
const extra = [...found.keys()].filter(k => !ALLOWED.has(k));
assert.deepEqual(extra, [], `a page-level :has() makes every chat insert re-check the whole page: read a has_flags.js attribute instead (task #25535):\n${extra.join('\n')}`);
const gone = [...ALLOWED].filter(k => !found.has(k));
assert.deepEqual(gone, [], `these allowed rules are gone: take them off the list (it only goes down):\n${gone.join('\n')}`);
// Every :has() costs at each insert under its subject; a non-subject one with a :not() argument (the needs ledger's, the hidden-state ones) restyled ~13,500 icons per batch of
// older chat turns at 390 (task #25535). New rules read a has_flags.js name instead: the count of :has() in the stylesheets only goes down.
const HAS_MAX = 316;
let has = 0;
for (const f of fs.readdirSync(CSS).filter(f => f.endsWith('.css'))) has += fs.readFileSync(path.join(CSS, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split(':has(').length - 1;
assert.ok(has <= HAS_MAX, `${has} :has() in the stylesheets, at most ${HAS_MAX}: give the new rule a has_flags.js name (data-kids / data-deep) instead (task #25535)`);
if (has < HAS_MAX) console.log(`page_has_census: ${has} :has() now, under ${HAS_MAX}: lower HAS_MAX to ${has}`);
console.log(`page_has_census: ok (${found.size} page-level :has() rules, all focus rules on the list; ${has} :has() in all, at most ${HAS_MAX})`);
