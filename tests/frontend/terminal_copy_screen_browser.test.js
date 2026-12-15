// Copy screen (#6694, the phone terminal audit #6669 finding 6): a long press on the terminal's canvas selects nothing, so the Terminal view's header has a "Copy screen" button that copies the text on the screen
// (the rows shown, trailing spaces and blank rows dropped). It is in the Terminal view only, 44 px on a phone, and says what happened in a toast.
const { viewModeJs } = require('./helpers/live_view_mode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`window.__m.add('cp-a', 'A', 4, { sleeping: false }); true`); await select('cp-a');
        await ev(viewModeJs('chat'));
        // (no "not in the Chat view" check at 390: the phone agent row of the approved mock (task #21257, phone_agent_top_bar) shows Copy, Search, Files and Chat beside each other in both views; whether the row's sheet had loaded decided this check)
        await ev(viewModeJs('terminal'));
        const phone = require('./helpers/agent_phone_menu')(ev, waitFor);
        await phone.open();
        const box = await ev(`(() => { const b = document.querySelector('[data-agent-action="terminal-copy-screen-btn"]'), r = b.getBoundingClientRect(); return { w: r.width, h: r.height, name: b.textContent }; })()`);
        assert.ok(box.w >= 44 && box.h >= 44, 'Copy is a 44 px menu target: '+JSON.stringify(box));
        assert.equal(box.name, 'Copy screen');
        // The terminal gets text; the clipboard is stubbed so the test reads what was copied.
        await ev(`window.__copied = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: t => { window.__copied = t; return Promise.resolve(); } }, configurable: true }); true`);
        const XT = `(await import((window.__coralStatic||'/static/')+'xterm_renderer.js'))`;
        await waitFor(`(async () => { const t = ${XT}.getTerminal(); return !!t && !!t.textarea; })()`, 'the terminal', 8000);
        await ev(`(async () => { const t = ${XT}.getTerminal(); await new Promise(r => t.write('\\x1b[2J\\x1b[Hfirst line   \\r\\n\\r\\nthird line\\r\\n', r)); return true; })()`);
        await phone.action('terminal-copy-screen-btn');
        await waitFor(`window.__copied !== null`, 'the copy', 5000);
        assert.equal(await ev(`window.__copied`), 'first line\n\nthird line', 'the screen text: trailing spaces and blank rows dropped, inner blank row kept');
        // a line the terminal wrapped at its width is one line again in the copy; a line that ended is not joined to the next
        const cols = await ev(`(async () => ${XT}.getTerminal().cols)()`);
        const long = 'word '.repeat(Math.ceil(cols * 1.6 / 5)).trim();
        await ev(`(async () => { const t = ${XT}.getTerminal(); await new Promise(r => t.write('\\x1b[2J\\x1b[H' + ${JSON.stringify(long)} + '\\r\\nnext line\\r\\n', r)); window.__copied = null; return true; })()`);
        await phone.action('terminal-copy-screen-btn');
        await waitFor(`window.__copied !== null`, 'the second copy', 5000);
        assert.equal(await ev(`window.__copied`), long + '\nnext line', 'a wrapped line is copied whole');
        await waitFor(`/Terminal text copied/.test(document.body.innerText)`, 'a toast says it was copied');
        console.log('PASS terminal copy screen');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
