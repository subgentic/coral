// Stop stays on the message box's one row of buttons while it says "Stopping…" (task #27521, walk #27508 finding 5): the longer word dropped a button to a second line, the box grew and the chat moved, for two
// seconds. The agent is agent_view_harness.js's in-page mock, working; Stop is pressed for real.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const w of [1280, 1024, 1800]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile: false });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('stp', 'S', 4, { sleeping: false }); window.selectLiveSession('stp', 'claude', 'stp-id', 'local')`);
            await waitFor(`window.__rendered().length === 4`, `${w}: the chat`);
            await ev(`(T.ws.handleCoralMessage({ type: 'coral_diff', changed: [{ ...window.__m.entry(window.__m.agents['stp-id']), working: true, status: 'working' }] }), true)`);
            await waitFor(`document.getElementById('command-pane').getAttribute('data-stop-now') === 'true' && window.__vis('#command-pane .btn-esc')`, `${w}: Stop offered`);
            const shape = () => ev(`(() => { const p = document.getElementById('command-pane'), t = p.querySelector('.command-pane-toolbar');
                const rows = new Set([...t.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => { const r = b.getBoundingClientRect(); return Math.round((r.top + r.height / 2) / 8); }));
                return { pane: Math.round(p.getBoundingClientRect().height), toolbar: Math.round(t.getBoundingClientRect().height), rows: rows.size, send: Math.round(p.querySelector('.btn-send').getBoundingClientRect().x), stop: Math.round(p.querySelector('.btn-esc').getBoundingClientRect().width), word: getComputedStyle(p.querySelector('.btn-esc .esc-label-chat'), '::after').content }; })()`);
            const before = await shape();
            await ev(`document.querySelector('#command-pane .btn-esc').click(), true`);
            await waitFor(`document.getElementById('command-pane').getAttribute('data-stopping') === 'true'`, `${w}: Stopping`);
            const after = await shape();
            console.log(w, JSON.stringify({ before, after }));
            assert.match(after.word, /Stopping/, `${w}: it says Stopping`);
            assert.deepEqual([after.pane, after.toolbar, after.rows, after.send], [before.pane, before.toolbar, before.rows, before.send], `${w}: the box keeps its size and Send its place`);
        }
        console.log('PASS chat_stopping_width');
    } catch (e) { console.error(e); process.exitCode = 1; }
    process.exit(process.exitCode || 0);
})();
