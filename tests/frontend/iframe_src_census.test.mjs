// Every place the dashboard gives an iframe an address (#4718, Security's rider 4): the Inbox frame's address is the constant '/inbox', and the
// only frames whose address comes from data are named here, each with why that is safe. A new `iframe.src = ...` fails this until it is looked at.
//   agent_ui.js         (none since #5090: a panel on a local Coral goes through panel_sandbox.js's host frame, as on the hub)
//   artifact_preview.js the Linked preview: an external https address in a locked sandbox (no scripts, forms, popups or navigation)
//   panel_sandbox.js    the constant address of the panel host page
//   artifact_scripts.js the constant address of the trusted-HTML host page (#14730, design v3 read and approved by Security)
//   view_sandbox.js     the constant address of the custom-view host page
//   artifact_html_marks.js the constant address of the plain HTML preview's marks host page (#622 revision 4, read and approved by Security; step 3a PASS)
//   inbox_tab.js        the constant '/inbox'
//   artifacts_tab.js    the constant '/artifacts'
//   inbox_sidebar.js    the three constants of HUB_FRAMES (/inbox/hub/needs, /tasks, /saved): the Hub-served dashboard's own Inbox frames the Hub's pages (Goal #100)
// node iframe_src_census.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STATIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'coral-go', 'pkg', 'frontend', 'static');
// Reef: a constant same-origin static artwork page; only the board query is data, encoded with URLSearchParams. Security reviews this sink in #22936.
const ALLOWED = { 'reef_view.js': 1, 'artifact_preview.js': 1, 'artifact_scripts.js': 1, 'artifact_html_marks.js': 1, 'panel_sandbox.js': 1, 'view_sandbox.js': 1, 'inbox_tab.js': 1, 'artifacts_tab.js': 1, 'inbox_sidebar.js': 2 }; // inbox_sidebar.js: two, both from HUB_FRAMES (the constants below): the frame's creation, and the re-set when a kept frame's address changed (#17584)
const found = {};
for (const f of fs.readdirSync(STATIC).filter(n => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(STATIC, f), 'utf8');
    // A frame variable: created as an iframe in this file, then given an address with .src = or setAttribute('src').
    const frames = [...src.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*document\.createElement\(\s*['"]iframe['"]\s*\)/g)].map(m => m[1]);
    const names = new Set([...frames, 'frame', 'iframe']);
    let n = 0;
    for (const v of names) {
        n += (src.match(new RegExp(`\\b${v}\\.src\\s*=`, 'g')) || []).length;
        n += (src.match(new RegExp(`\\b${v}\\.setAttribute\\(\\s*['"]src['"]`, 'g')) || []).length;
    }
    if (/getElementById\(['"]\w*frame['"]\)[^;]*setAttribute\(\s*['"]src['"]/.test(src)) n++;
    if (n) found[f] = n;
}
assert.deepEqual(found, ALLOWED, `the dashboard's iframe addresses: ${JSON.stringify(found)}; a new one needs a look from Security and a line in this test`);
// A frame can also get its whole document from data with srcdoc (always inside a sandbox and a CSP meta of its own: sandbox_frame.js,
// panel_sandbox.js and view_sandbox.js explain why), or be built in an HTML string. Both are counted here too, so a new one needs a look.
// #17818: artifact_versions.js draws the Before / after of an HTML file's versions with the same lockFrame + sandboxedDoc as artifact_list_compare.js (Security reviews the sink).
// #17522: comparison HTML uses lockFrame + sandboxedDoc, with no script-trust path. Security reviews the new sink.
// #627: those five (the artifact preview, version compare, version history, a hub view's source and the Files tab) now go through sandbox_frame.js
// fillFrame, the one place an inert preview gets its document: preview_doc.js's CSP <meta> and its cleaner (link hints, meta refresh, nested frames).
const SRCDOC = { 'sandbox_frame.js': 1 };
const srcdocFound = {};
for (const f of fs.readdirSync(STATIC).filter(n => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(STATIC, f), 'utf8');
    const n = (src.match(/\.srcdoc\s*=/g) || []).length;
    if (n) srcdocFound[f] = n;
    assert.ok(!/<iframe/i.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), `${f} builds an iframe in an HTML string: give it a look from Security and a line in this test`);
}
assert.deepEqual(srcdocFound, SRCDOC, `frames given a document with srcdoc: ${JSON.stringify(srcdocFound)}; a new one needs a look from Security and a line in this test`);
const TEMPLATES = path.join(STATIC, '..', 'templates');
const withIframe = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/<iframe/i.test(fs.readFileSync(p, 'utf8').replace(/<!--[\s\S]*?-->/g, ''))) withIframe.push(path.relative(TEMPLATES, p)); } })(TEMPLATES);
assert.deepEqual(withIframe.sort(), [], `templates with an iframe: ${withIframe}; a new one needs a look from Security and a line in this test (the Inbox frame is made by inbox_tab.js when the tab is first shown, so no page carries an empty one)`);
// The Inbox frame: the address is a constant in inbox_tab.js and is not in the template.
const inbox = fs.readFileSync(path.join(STATIC, 'inbox_tab.js'), 'utf8');
assert.match(inbox, /const INBOX_URL = '\/inbox';/);
assert.equal((inbox.match(/setAttribute\('src', /g) || []).length, 1);
assert.match(inbox, /setAttribute\('src', INBOX_URL\)/);
assert.match(inbox, /createElement\('iframe'\)/);
assert.match(inbox, /frame\.setAttribute\('referrerpolicy', 'no-referrer'\)/);
assert.match(inbox, /frame\.setAttribute\('allow', ''\)/);
assert.ok(!/sandbox/.test(inbox.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), 'the Inbox frame is the hub\'s own page, no sandbox attribute is set');
// The Hub-served Inbox's frames (Goal #100): the addresses are the constants of HUB_FRAMES, the one src is taken from it, and the frame is as locked down as the Inbox frame.
const sidebar = fs.readFileSync(path.join(STATIC, 'inbox_sidebar.js'), 'utf8');
assert.match(sidebar, /const HUB_FRAMES = \{ needs: '\/inbox\/hub\/needs', tasks: '\/inbox\/hub\/tasks', saved: '\/inbox\/hub\/saved' \};/);
assert.equal((sidebar.match(/setAttribute\('src', /g) || []).length, 1);
assert.match(sidebar, /setAttribute\('src', HUB_FRAMES\[key\]\)/);
assert.equal((sidebar.match(/\bframe\.src\s*=/g) || []).length, 1); // the kept frame's re-set (#17584): the same constant, only when its address changed
assert.match(sidebar, /frame\.src = HUB_FRAMES\[key\]/);
assert.match(sidebar, /createElement\('iframe'\)/);
assert.match(sidebar, /f\.setAttribute\('referrerpolicy', 'no-referrer'\)/);
assert.match(sidebar, /f\.setAttribute\('allow', ''\)/);
assert.ok(!/sandbox/.test(sidebar.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), 'the Hub pages are the hub\'s own, no sandbox attribute is set');
console.log('PASS iframe_src_census: ' + Object.keys(found).join(', '));
