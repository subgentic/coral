// #622 step 3 (the approved note revision 4, sections 3, 4 and 7): comments on a place in an HTML file's preview, against the REAL isolated server.
// The plain preview is the marks host (/static/artifact_marks_host.html, its nonce in headers): the file's <script>, on...= handler and
// javascript: link do not run, while Coral's marking script does. A selection in the preview offers "Add comment"; the server places the quote
// (its context, locator and source lines); "Comment on an element" comments on the block clicked; open comments are marked in the page (CSS
// Custom Highlight API) and a card and its mark lead to each other. With the file's scripts on, the marking script runs first in the file's
// frame: marks still work, a forged message proposes at most a quote the server refuses, and nothing proposed while the composer is open is
// taken. 1280 px and 390 px. Drives Chrome over CDP through agent_view_harness.js; the file's frames are read in isolated worlds (the
// debugger can reach an opaque-origin frame, the page cannot).
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { guardSettings } = require('./helpers/settings_guard');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const HTML = [
    '<h1>Weekly report</h1>',
    '<p>The build is green.</p>',
    '<h2 id="m">Measurements</h2>',
    '<table><tr><th>Step</th><th>Time</th></tr><tr><td>Build</td><td id="t1">4 min</td></tr></table>',
    '<p>The build is green again.</p>',
    '<p id="o">idle</p>',
    '<img id="pic" src="data:," onerror="document.getElementById(\'o\').textContent=\'HANDLER\'" alt="x" width="40" height="20">',
    '<p><a id="js" href="javascript:document.getElementById(\'o\').textContent=\'LINK\'">a link</a></p>',
    '<script>document.getElementById("o").textContent = "RAN";</script>',
    `<!-- run ${crypto.randomBytes(8).toString('hex')} -->`, // a file of its own per run: a stress run reuses the server, and an earlier run's comments would be on the same digest
].join('\n');
const HEX = crypto.createHash('sha256').update(HTML).digest('hex');
const DATA = process.env.CORAL_TEST_DATA_DIR || '';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const guard = await guardSettings();
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const comments = async () => (await api('GET', `/api/artifacts/${HEX}/comments?state=all`)).body.comments || [];
    const drafts = async () => (await api('GET', `/api/artifacts/${HEX}/review-drafts`)).body.drafts || [];
    // The file's own frame: the host is a target of its own (an opaque origin), the file's frame is its child; read in an isolated world.
    const inFile = async (hostRe, expression) => {
        const { targetInfos } = await client.Target.getTargets();
        const host = targetInfos.filter(t => t.type === 'iframe' && hostRe.test(t.url)).pop();
        if (!host) return undefined;
        const { sessionId } = await client.Target.attachToTarget({ targetId: host.targetId, flatten: true });
        try {
            await client.send('Page.enable', {}, sessionId);
            const { frameTree } = await client.send('Page.getFrameTree', {}, sessionId);
            const child = (frameTree.childFrames || [])[0];
            if (!child) return undefined;
            const { executionContextId } = await client.send('Page.createIsolatedWorld', { frameId: child.frame.id, worldName: 'probe' }, sessionId);
            const r = await client.send('Runtime.evaluate', { contextId: executionContextId, expression, returnByValue: true, awaitPromise: true }, sessionId);
            if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
            return r.result.value;
        } finally { await client.Target.detachFromTarget({ sessionId }).catch(() => {}); }
    };
    const PLAIN = /artifact_marks_host\.html/, SCRIPTED = /artifact_host\.html/;
    const until = async (fn, what, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => undefined); if (v) return v; if (Date.now() > end) throw new Error('timed out: ' + what); await new Promise(r => setTimeout(r, 100)); } }; // sleep-ok: polls a frame the page cannot see into
    // a selection in the file's frame, made where the person would make it: the copy of `text` inside the element matching `sel`
    const selectIn = (hostRe, sel, text) => inFile(hostRe, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const i = n.data.indexOf(${JSON.stringify(text)}); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + ${text.length}); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; } } return false; })()`);
    // a real click at an element of the file: its box in the frame, plus the frame's place in the page
    const clickIn = async (hostRe, sel, side = 'center') => {
        await inFile(hostRe, `(() => { const t = ${JSON.stringify(sel)}; const el = document.querySelector(t.startsWith('text:') ? t.slice(5).split('|')[0] : t); el.scrollIntoView({ block: 'start' }); return true; })()`); // a person clicks what they can see
        const box = await inFile(hostRe, `(() => { const r = (${JSON.stringify(sel)}.startsWith('text:') ? (() => { const t = ${JSON.stringify(sel)}.slice(5).split('|'); const el = document.querySelector(t[0]); const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const i = n.data.indexOf(t[1]); if (i >= 0) { const g = document.createRange(); g.setStart(n, i); g.setEnd(n, i + t[1].length); return g; } } })() : document.querySelector(${JSON.stringify(sel)})).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        const frame = await ev(`(() => { const f = [...document.querySelectorAll('#artifact-viewer iframe')].find(f => ${hostRe}.test(f.src)); const r = f.getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
        const x = frame.x + box.x, y = frame.y + box.y;
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
        await Input.dispatchMouseEvent({ type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await Input.dispatchMouseEvent({ type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    };
    const open = async () => {
        await ev(`(() => { const c = document.querySelector('#artifact-viewer:not([hidden]) .artifact-viewer-close'); if (c) c.click(); return true; })()`);
        await ev(`(() => { const m = document.getElementById('confirm-modal'); if (m && m.getClientRects().length) document.getElementById('confirm-modal-yes').click(); return true; })()`); // "Leave document?": the drafts written above stay saved
        await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(m => m.openArtifactViewer('${HEX}', { filename: 'report.html', mediaType: 'text/html' })); true`);
        await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden]) .artifact-linked-preview iframe') && !!document.querySelector('.ac-panel')`, 'the viewer with its preview and panel', 10000);
    };
    const write = async (text) => {
        await waitFor(`!!document.querySelector('.ac-panel .ac-input')`, 'the composer', 5000);
        return ev(`(() => { const ta = document.querySelector('.ac-panel .ac-input'); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); ta.closest('form').requestSubmit(); return true; })()`);
    };
    // saved on the server AND the panel's composer closed (an open composer ignores what the frame proposes, by design)
    const saved = async (body) => { const c = await until(async () => [...await drafts(), ...await comments()].find(c => c.body === body), `"${body}" saved`, 15000); await waitFor(`!document.querySelector('.ac-panel .ac-composer .ac-quote')`, 'the composer closed', 15000); return c; };
    try {
        assert.ok(DATA, 'run under run_cdp_suites.mjs (CORAL_TEST_DATA_DIR names the isolated server\'s folder)');
        const dir = path.join(DATA, 'artifacts', 'objects');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, HEX), HTML);
        fs.writeFileSync(path.join(dir, HEX + '.json'), JSON.stringify({ name: 'report.html', media_type: 'text/html', size: Buffer.byteLength(HTML), digest: HEX }));
        // its one upload record, as an upload writes it (with its document id): a "Run scripts" click is remembered per record (#622, step 3b)
        const up = path.join(DATA, 'artifacts', 'uploads', 'marks-test');
        fs.mkdirSync(up, { recursive: true });
        fs.writeFileSync(path.join(up, HEX + '.json'), JSON.stringify({ name: 'report.html', media_type: 'text/html', size: Buffer.byteLength(HTML), digest: 'sha256:' + HEX, created_at: new Date().toISOString(), doc_id: crypto.randomBytes(16).toString('hex') }));
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);

        // 1. The plain preview is the marks host: only Coral's script runs
        await open();
        await waitFor(`[...document.querySelectorAll('#artifact-viewer iframe')].some(f => /artifact_marks_host\\.html/.test(f.src))`, 'the marks host', 8000);
        const attrs = await ev(`(() => { const f = [...document.querySelectorAll('#artifact-viewer iframe')].find(f => /artifact_marks_host/.test(f.src)); return { sandbox: f.getAttribute('sandbox'), allow: f.getAttribute('allow') }; })()`);
        check('the plain preview is the marks host, sandboxed with allow-scripts only', attrs.sandbox === 'allow-scripts' && attrs.allow === '', JSON.stringify(attrs));
        await until(() => inFile(PLAIN, `document.readyState === 'complete' && !!document.getElementById('o')`), 'the file in the host');
        await inFile(PLAIN, `document.getElementById('js').click(), true`);
        check("the file's <script>, on...= handler and javascript: link do not run", await inFile(PLAIN, `document.getElementById('o').textContent`) === 'idle');
        check('the marking script runs: it sees the highlight registry', await inFile(PLAIN, `typeof CSS.highlights === 'object'`) === true);

        // 2. A selection in the preview: Add comment, the composer, and the server places it
        try { await waitFor(`!!document.querySelector('.ac-panel .ac-whole') || !!document.querySelector('.ac-panel .empty-state')`, 'the panel to load', 20000); }
        catch (e) { console.log('the panel was: ' + await ev(`(document.querySelector('.ac-panel') || {}).outerHTML?.slice(0, 1500)`)); throw e; }
        check('the second copy is selected in the file', await selectIn(PLAIN, 'p:nth-of-type(2)', 'build is green'));
        await waitFor(`!!document.querySelector('.ac-selbtn') && !document.querySelector('.ac-selbtn').hidden`, 'Add comment by the selection in the preview', 5000);
        const btn = await ev(`(() => { const b = document.querySelector('.ac-selbtn').getBoundingClientRect(), f = [...document.querySelectorAll('#artifact-viewer iframe')].find(f => /artifact_marks_host/.test(f.src)).getBoundingClientRect(); return { inside: b.top >= f.top && b.top <= f.bottom + 40 }; })()`);
        check('Add comment is beside the selection in the preview', btn.inside, JSON.stringify(btn));
        await ev(`document.querySelector('.ac-selbtn').click(); true`);
        await waitFor(`!!document.querySelector('.ac-panel .ac-composer .ac-quote')`, 'the composer with the quote', 5000);
        check('the composer quotes the selected text', await ev(`document.querySelector('.ac-panel .ac-composer .ac-quote').textContent`) === 'build is green');
        await write('Which build?');
        const first = await saved('Which build?');
        const a1 = first.anchor || {};
        check('the server placed the selection: the second copy, its context, locator and source line', a1.space === 'html-text' && a1.quote === 'build is green' && a1.element === 'h2 "Measurements" > p 1' && /^ again\./.test(a1.suffix || '') && a1.start_line === 5, JSON.stringify(a1));

        // 3. Comment on an element: a click on a table cell
        await ev(`document.querySelector('.ac-element-mode').click(); true`);
        check('Comment on an element is pressed', await ev(`document.querySelector('.ac-element-mode').getAttribute('aria-pressed')`) === 'true');
        await clickIn(PLAIN, '#t1');
        await waitFor(`!!document.querySelector('.ac-panel .ac-composer .ac-quote')`, 'the composer on the cell', 5000);
        check('the composer quotes the cell', await ev(`document.querySelector('.ac-panel .ac-composer .ac-quote').textContent`) === '4 min');
        check('element mode ends with the click', await ev(`document.querySelector('.ac-element-mode').getAttribute('aria-pressed')`) === 'false');
        await write('Slow.');
        const cell = (await saved('Slow.')).anchor || {};
        check('the cell is placed by its position: its locator and the agent\'s id', cell.space === 'html-text' && cell.quote === '4 min' && cell.element === 'h2 "Measurements" > table 1 > row 2 > cell 2' && cell.block_id === 't1', JSON.stringify(cell));
        await ev(`document.querySelector('.ac-element-mode').click(); true`);
        await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
        check('Esc leaves element mode', await ev(`document.querySelector('.ac-element-mode').getAttribute('aria-pressed')`) === 'false');

        // 4. Marks: two published comments on the two copies; a card leads to its mark and a mark to its card
        const c0 = (await api('POST', `/api/artifacts/${HEX}/comments`, { body: 'first copy', anchor: { space: 'html-text', quote: 'build is green', occurrence: 0 } })).body;
        const c1 = (await api('POST', `/api/artifacts/${HEX}/comments`, { body: 'second copy', anchor: { space: 'html-text', quote: 'build is green', occurrence: 1 } })).body;
        check('both comments are on the server', c0.id && c1.id && c0.anchor.element === 'h1 "Weekly report" > p 1', JSON.stringify({ c0: c0.anchor, c1: c1.anchor }));
        await open();
        await until(() => inFile(PLAIN, `CSS.highlights.has('coral-mark') && [...CSS.highlights.get('coral-mark')].length >= 2`), 'the marks in the page');
        check('the open comments are marked in the page, its DOM unchanged', await inFile(PLAIN, `!document.querySelector('mark, [data-coral-mark]')`) === true);
        await waitFor(`!!document.querySelector('.ac-card[data-id="${c0.id}"] .ac-jump')`, 'Show in text on the card', 5000);
        await ev(`document.querySelector('.ac-card[data-id="${c0.id}"] .ac-jump').click(); true`);
        await until(() => inFile(PLAIN, `CSS.highlights.has('coral-mark-flash')`), 'the mark lit by Show in text');
        check('Show in text lights the mark in the page', true);
        check('and makes its card current', await ev(`document.querySelector('.ac-card.ac-active') && document.querySelector('.ac-card.ac-active').dataset.id`) === String(c0.id));
        await clickIn(PLAIN, 'text:p:nth-of-type(2)|build is green');
        await waitFor(`document.querySelector('.ac-card.ac-active') && document.querySelector('.ac-card.ac-active').dataset.id === '${c1.id}'`, 'the mark clicked opens its card', 5000);
        check('a click on a mark makes its card current', true);
        await api('POST', `/api/artifacts/${HEX}/comments/${c0.id}/resolve`, {});
        await open();
        await until(() => inFile(PLAIN, `CSS.highlights.has('coral-mark') && [...CSS.highlights.get('coral-mark')].length === 1`), 'one mark left');
        check('a resolved comment is not marked', true);

        // 5. A quote that is not in the file is refused by the server, and the composer says why
        const refused = await api('POST', `/api/artifacts/${HEX}/comments`, { body: 'x', anchor: { space: 'html-text', quote: 'RAN', occurrence: 0 } });
        check('text only a script would draw is refused', refused.status === 400 && /not_in_text|not in the file/.test(JSON.stringify(refused.body)), JSON.stringify(refused));

        // 6. Scripts on: the marking script runs first in the file's frame, marks still work, forged messages do nothing worse than propose
        const on = await api('PUT', `/api/artifacts/${HEX}/trust-preview`);
        check('scripts turned on for this file, remembered for its one record', on.status === 200 && on.body.trusted === true && on.body.remembered === true, JSON.stringify(on));
        await open();
        await waitFor(`[...document.querySelectorAll('#artifact-viewer iframe')].some(f => /\\/artifact_host\\.html/.test(f.src))`, 'the scripted host', 8000);
        await until(() => inFile(SCRIPTED, `document.getElementById('o') && document.getElementById('o').textContent !== 'idle'`), "the file's script ran (its handler too: the last one to run wins)");
        await until(() => inFile(SCRIPTED, `CSS.highlights.has('coral-mark')`), 'the marks with scripts on');
        check('with scripts on, the file runs and its comment is still marked', true);
        await selectIn(SCRIPTED, 'p:nth-of-type(2)', 'green again');
        await waitFor(`!!document.querySelector('.ac-selbtn') && !document.querySelector('.ac-selbtn').hidden`, 'Add comment with scripts on', 5000);
        check('a selection with scripts on offers Add comment', true);
        await ev(`document.querySelector('.ac-selbtn').hidden = true; true`);
        // the file can read the channel (it shares the frame): its forged messages
        const forge = (msg) => inFile(SCRIPTED, `(() => { const ch = /\\)\\("([0-9a-f]+)"\\)/.exec(document.querySelector('script').textContent); window.parent.postMessage(Object.assign({ channel: ch ? ch[1] : '' }, ${JSON.stringify(msg)}), '*'); return !!ch; })()`);
        check('the file can read the channel', await forge({ type: 'coral-marks-click', id: 999999 }));
        await new Promise(r => setTimeout(r, 400)); // sleep-ok: a forged message must change NOTHING, so there is no event to wait for
        check('a click on an id the panel did not send does nothing', await ev(`!document.querySelector('.ac-card.ac-active') || document.querySelector('.ac-card.ac-active').dataset.id !== '999999'`));
        await forge({ type: 'coral-marks-selection', quote: 'x'.repeat(5000), occurrence: 0, rect: { x: 1, y: 1, w: 1, h: 1 } });
        await forge({ type: 'coral-marks-selection', quote: 'NOT IN THE FILE', occurrence: 0, rect: { x: 1e9, y: NaN, w: 1, h: 1 } });
        await forge({ type: 'coral-marks-unknown', quote: 'x' });
        await new Promise(r => setTimeout(r, 400)); // sleep-ok: as above
        check('an oversized quote, a rect that is not finite and an unknown type are dropped', await ev(`document.querySelector('.ac-selbtn').hidden`) === true);
        // Security's review of step 3a (4 and 5): an element message the person did not ask for (element mode off) opens nothing, and a flood of the same rects redraws nothing
        await forge({ type: 'coral-marks-element', quote: 'Weekly report', position: 0, rect: { x: 1, y: 1, w: 1, h: 1 } });
        await new Promise(r => setTimeout(r, 400)); // sleep-ok: as above
        check('an element message with element mode off opens no composer', await ev(`!document.querySelector('.ac-panel .ac-composer .ac-quote')`) === true);
        await forge({ type: 'coral-marks-rects', rects: [] }); await forge({ type: 'coral-marks-rects', rects: [] });
        await new Promise(r => setTimeout(r, 1100)); // sleep-ok: the next second's messages, past the rate window
        await ev(`(() => { window.__acMut = 0; window.__acObs = new MutationObserver(l => { window.__acMut += l.length; }); window.__acObs.observe(document.querySelector('.ac-panel'), { subtree: true, childList: true, attributes: true, characterData: true }); return true; })()`);
        for (let i = 0; i < 15; i++) await forge({ type: 'coral-marks-rects', rects: [] });
        await new Promise(r => setTimeout(r, 400)); // sleep-ok: as above
        const mut = await ev(`(() => { window.__acObs.disconnect(); return window.__acMut; })()`);
        check('a flood of unchanged rects does not redraw the panel', mut === 0, String(mut));
        // a flood that changes what is placed every time redraws about once a second, not once a message (Security, #622 step 3b review 4)
        await new Promise(r => setTimeout(r, 1100)); // sleep-ok: past the rate window and the redraw cap
        await ev(`(() => { window.__acCb = 0; window.__acObs = new MutationObserver(() => { window.__acCb++; }); window.__acObs.observe(document.querySelector('.ac-panel'), { subtree: true, childList: true, attributes: true, characterData: true }); return true; })()`);
        for (let i = 0; i < 20; i++) await forge({ type: 'coral-marks-rects', rects: i % 2 ? [] : [{ id: c1.id, placed: true }] });
        await new Promise(r => setTimeout(r, 1500)); // sleep-ok: the capped redraw lands within the next second
        const redraws = await ev(`(() => { window.__acObs.disconnect(); return window.__acCb; })()`);
        check('a flood that changes what is placed redraws at most about once a second', redraws <= 4, String(redraws));
        // a link in a scripts-on file: its #link scrolls in place and a leaving link goes nowhere (the file's own javascript: link still runs)
        check('with scripts on the file keeps its links', await inFile(SCRIPTED, `document.getElementById('js').getAttribute('href').startsWith('javascript:')`) === true);
        await forge({ type: 'coral-marks-selection', quote: 'NOT IN THE FILE', occurrence: 0, rect: { x: 1, y: 1, w: 1, h: 1 } });
        await waitFor(`!document.querySelector('.ac-selbtn').hidden`, 'a forged selection is only a proposal', 5000);
        await ev(`document.querySelector('.ac-selbtn').click(); true`);
        await write('forged');
        await waitFor(`/not in the file|script may have drawn/.test((document.querySelector('.ac-panel') || {}).textContent || '')`, 'the refusal in the panel', 6000);
        check('a forged quote is refused by the server, and the panel says why', !(await comments()).some(c => c.body === 'forged') && !(await drafts()).some(c => c.body === 'forged'));
        await ev(`(() => { const c = document.querySelector('.ac-panel .ac-cancel') || [...document.querySelectorAll('.ac-panel button')].find(b => /cancel/i.test(b.textContent)); if (c) c.click(); return true; })()`);
        await ev(`(() => { const w = document.querySelector('.ac-panel .ac-whole'); if (w) w.click(); return true; })()`);
        await waitFor(`!!document.querySelector('.ac-panel .ac-input')`, 'a composer open', 5000);
        await forge({ type: 'coral-marks-selection', quote: 'build is green', occurrence: 0, rect: { x: 1, y: 1, w: 1, h: 1 } });
        await new Promise(r => setTimeout(r, 400)); // sleep-ok: as above
        check('a selection sent while the composer is open is ignored', await ev(`document.querySelector('.ac-selbtn').hidden`) === true);
        for (let i = 0; i < 60; i++) await forge({ type: 'coral-marks-hello' });
        check('a flood leaves the dashboard answering', await ev(`1 + 1`) === 2);
        await api('DELETE', `/api/artifacts/${HEX}/trust-preview`);

        // 7. 390 px: a selection in the preview offers Add comment above the footer
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await open();
        await until(() => inFile(PLAIN, `!!document.getElementById('o')`), 'the file at 390 px');
        await selectIn(PLAIN, 'h1', 'Weekly');
        await waitFor(`!!document.querySelector('.ac-selbtn') && !document.querySelector('.ac-selbtn').hidden`, 'Add comment at 390 px', 5000);
        const phone = await ev(`(() => { const b = document.querySelector('.ac-selbtn').getBoundingClientRect(); return { right: b.right <= innerWidth, bottom: b.bottom <= innerHeight }; })()`);
        check('at 390 px Add comment shows inside the screen', phone.right && phone.bottom, JSON.stringify(phone));
        // section 6 of the note: on a phone, element mode is a tap, then a tap again to confirm (a long press selecting a word is a phone's own gesture: desktop Chrome's emulation opens a menu instead, so it is not driven here)
        const at390 = async (sel) => {
            const box = await inFile(PLAIN, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + Math.min(12, r.width / 2), y: r.top + r.height / 2 }; })()`);
            const frame = await ev(`(() => { const f = [...document.querySelectorAll('#artifact-viewer iframe')].find(f => ${PLAIN}.test(f.src)); const r = f.getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
            return { x: frame.x + box.x, y: frame.y + box.y };
        };
        const tap = async ({ x, y }) => { await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x, y, id: 1 }] }); await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); };
        await ev(`document.querySelector('.ac-selbtn').hidden = true; true`);
        await ev(`document.querySelector('#artifact-viewer .ac-element-mode').click(); true`);
        const tcell = await at390('#t1');
        const onTop = await ev(`(() => { const e = document.elementFromPoint(${tcell.x}, ${tcell.y}); return !!e && e.tagName === 'IFRAME'; })()`);
        check('390: in element mode the preview is not under the sheet', onTop === true);
        await tap(tcell);
        await new Promise(r => setTimeout(r, 400)); // sleep-ok: the first tap only outlines, so there is no event to wait for
        check('390: the first tap opens no composer', await ev(`!document.querySelector('.ac-panel .ac-composer .ac-quote')`) === true);
        await tap(tcell);
        await waitFor(`!!document.querySelector('.ac-panel .ac-composer .ac-quote')`, '390: the composer on the cell', 5000);
        check('390: the second tap on the same block opens the composer on it', await ev(`document.querySelector('.ac-panel .ac-composer .ac-quote').textContent`) === '4 min');
        await ev(`(() => { const c = [...document.querySelectorAll('.ac-panel .ac-composer button')].find(b => /cancel/i.test(b.textContent)); if (c) c.click(); return true; })()`);
        await waitFor(`!document.querySelector('.ac-panel .ac-composer .ac-quote')`, '390: the composer closed', 5000);
        await Emulation.setTouchEmulationEnabled({ enabled: false });
    } catch (e) { console.error(e); results.push(false); }
    finally { await guard.restore().catch(() => {}); try { await client.close(); } catch (_) {} }
    const failed = results.filter(r => !r).length;
    console.log(`artifact_html_marks_browser: ${results.length - failed}/${results.length} passed`);
    process.exitCode = failed ? 1 : 0;
})();
