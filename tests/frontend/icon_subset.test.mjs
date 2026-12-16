// The Material Icons subset keeps every icon the dashboard's source can show (#3973). The font is a ligature font, so an icon missing
// from it renders as its name ("flight_takeoff" as text). icon_names.mjs scans the source; fixtures/material-icons.names.txt lists
// what the shipped subset holds (written by coral-go/tools/subset_icons.py). node icon_subset.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanIcons, allNames, FRONTEND, candidates, codePoints } from './icon_names.mjs';

const FONTS = path.join(FRONTEND, 'static/vendor/fonts');
const subset = new Set(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'material-icons.names.txt'), 'utf8').split('\n').filter(Boolean));
const all = allNames();

const { names, codePoints: points } = scanIcons();
assert.ok(names.length > 50, `the scan finds the dashboard's icons (${names.length})`);
const missing = names.filter(n => !subset.has(n));
assert.deepEqual(missing, [], `icons the source can show but the font subset lacks (they would render as text): rebuild it with coral-go/tools/subset_icons.py. Missing: ${missing.join(', ')}`);
for (const n of subset) assert.ok(all.has(n), `${n} is in the subset but is not a Material Icons name`);
assert.ok(fs.statSync(path.join(FONTS, 'material-icons.woff2')).size < 30 * 1024, 'the icon font stays a subset (the full font is 129 KB)');
assert.ok(subset.size < 400, `the subset is ${subset.size} icons: the full set is ${all.size}`);

// the scanner itself: the places an icon name is written, and what is not a name
assert.deepEqual([...candidates(`<span class="material-icons">close</span> el.textContent = 'arrow_back'; icon: "folder_open"; x = 'not a name'`)].sort(), ['arrow_back', 'close', 'folder_open']);
assert.ok(candidates('<i class="material-icons"> add </i>').has('add'), 'element text with spaces');
// #15691: a setting's value named by a source key is not an icon's text, but the same word as an icon still is
assert.ok(!candidates(`body.package_source = 'upload'; if (st.source === 'upload') {} x = { source: 'upload', title: 'T' }`).has('upload'), 'a package source is not an icon');
assert.ok(candidates(`el.textContent = 'upload'; icon: 'upload'`).has('upload'), 'an icon named upload still counts');
assert.ok(!candidates(`x = { kind: 'item', file: 'book' }`).has('book') && candidates(`el.textContent = 'book'`).has('book'), 'a shared row\'s file kind is not an icon; the same word as icon text still is (task #22445)');
// #13756, #26994, #27056: a compared string and a variable are not icon text
const js = '/repo/static/a.js';
const has = (src, name, file = js) => candidates(src, file).has(name);
assert.ok(!has('let frame = 0, gesture = null; const g = gesture; gesture = null; x = gesture)', 'gesture'), 'a variable named gesture is not an icon');
assert.ok(!has("touched = e.pointerType !== 'mouse';", 'mouse') && !has("if ('mouse' === kind) {}", 'mouse') && !has("switch (k) { case 'mouse': break; }", 'mouse'), 'a compared string is not an icon');
assert.ok(!has("type === 'list'; x.type != 'list'", 'list'), 'a lexer token comparison is not an icon');
assert.ok(has("icon.textContent = 'mouse'", 'mouse') && has("if (k === 'x') el.textContent = 'mouse'", 'mouse') && has("el.textContent = on ? 'mouse' : 'close'", 'mouse'), 'the same word as icon text still counts');
assert.ok(has("h = '<span class=\"material-icons\">mouse</span>'", 'mouse') && has("x = { icon: 'gesture' }", 'gesture') && has("t = ['tab', 'gesture']", 'gesture'), 'markup, an icon key and a list still count');
assert.ok(has('<i data-icon=gesture)', 'gesture', '/repo/static/a.html'), 'an unquoted value in markup still counts');

// an icon a script draws that the subset lacks still fails: a made-up dashboard folder with one
const mutant = fs.mkdtempSync(path.join(os.tmpdir(), 'icon-subset-'));
try {
    const lacking = [...all].find(n => !subset.has(n) && /^[a-z]+_[a-z_]+$/.test(n));
    fs.writeFileSync(path.join(mutant, 'a.js'), `el.innerHTML = '<span class="material-icons">${lacking}</span>';`);
    assert.deepEqual(scanIcons(mutant).names.filter(n => !subset.has(n)), [lacking], 'a used icon that is not in the subset is reported');
} finally { fs.rmSync(mutant, { recursive: true, force: true }); }

assert.deepEqual([...codePoints('a { content: "\\e5cd"; } &#xe5ce; \\ue5cf plain')].sort(), [0xe5cd, 0xe5ce, 0xe5cf]);
assert.equal(codePoints('no private use here').size, 0);
console.log(`PASS icon_subset: ${names.length} icons used, ${subset.size} in the subset, ${points.length} private-use code points`);

assert.equal(candidates('id="water"; el("g", {"opacity": 0}); value="today"', '/repo/static/reef/index.html').has('water'), false);
assert.ok(candidates('<span class="material-icons">water</span>', '/repo/static/reef/index.html').has('water'));
