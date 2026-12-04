// Task #24360: the Terminal backend row in Settings > Defaults never vanishes without a word. A read of GET /api/system/terminal-backend that fails
// (a slow or low-memory machine) hid all its rows with nothing in their place and no way back; now the row says "Couldn't read the terminal backend"
// with Try again, and Try again brings the switch once the read works. Drives Chrome over CDP against the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shown = id => `(() => { const r = document.getElementById(${JSON.stringify(id)})?.closest('.sv-row'); return !!r && !r.hidden && r.getClientRects().length > 0; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
        // The status read fails the first time, then answers (tmux usable, pty running).
        await ev(`(() => { const real = window.fetch; window.__tbFail = true; window.__tbReads = 0; window.fetch = (u, o) => {
            if (new URL(String(u), location.origin).pathname === '/api/system/terminal-backend' && (!o || !o.method || o.method === 'GET')) {
                window.__tbReads++;
                return window.__tbFail ? Promise.resolve(new Response('{"error":"busy"}', { status: 500, headers: { 'Content-Type': 'application/json' } }))
                    : Promise.resolve(new Response(JSON.stringify({ running: 'pty', saved: '', next: 'pty', forced: false, choice: true, leftover_tmux_agents: 0 }), { headers: { 'Content-Type': 'application/json' } }));
            }
            return real(u, o);
        }; return true; })()`);
        await ev(`(async () => { await window.showSettingsModal('agents'); return true; })()`);
        await waitFor(`!!document.getElementById('tb-unreadable') && window.__tbReads >= 1`, 'the status read');

        console.log('1. A failed read says so, in the row where the switch goes');
        await waitFor(shown('tb-unreadable'), 'the "Couldn\'t read" row', 5000, `({ reads: window.__tbReads, row: document.getElementById('tb-unreadable')?.closest('.sv-row')?.outerHTML.slice(0, 200) })`);
        const text = await ev(`document.getElementById('tb-unreadable').closest('.sv-row').textContent`);
        assert.ok(/Couldn't read the terminal backend/.test(text) && /Try again/.test(text), 'the row says it could not read, with Try again: ' + text);
        assert.equal(await ev(shown('tb-choice')), false, 'no switch while the read has failed');

        console.log('2. Try again reads again and brings the switch');
        await ev(`window.__tbFail = false; document.getElementById('tb-retry').click(); true`);
        await waitFor(shown('tb-choice'), 'the switch after Try again');
        assert.equal(await ev(shown('tb-unreadable')), false, 'the error row goes away once the read works');
        assert.equal(await ev(`document.getElementById('tb-choice').value`), 'pty', 'the switch shows the backend the next start uses');
        console.log('terminal_backend_unreadable: ok');
    } finally { await client.close(); }
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
