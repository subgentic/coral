// Task #30130 (the Operator: a stray horizontal scrollbar between the chat box's text and its model/Thinking/Stop/Send row): the message box wraps its text, so it never scrolls sideways: its horizontal overflow is hidden and no width, placeholder or long unbroken word gives it a sideways scroll. 1280, 700 and 390 px, a working agent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const STUB = `(() => { const real = window.fetch; window.__keys = [];
    window.fetch = (u, o = {}) => { if (/\\/api\\/sessions\\/live\\/[^/]+\\/keys$/.test(String(u)) && (o.method || 'GET').toUpperCase() === 'POST') { window.__keys.push(JSON.parse(o.body).keys); if (window.__keysFail) return Promise.resolve(new Response(JSON.stringify({ error: 'The agent is not taking input' }), { status: 409, headers: { 'content-type': 'application/json' } })); return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })); } return real(u, o); };
    return true; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        const row = patch => ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'session_header_updates.js'); const base = window.__m.entry(Object.values(window.__m.agents).find(a => a.name === 'ak')); m.updateWaitingIndicator({ ...base, session_id: 'ak-sid', ...${JSON.stringify(patch)} }); await new Promise(r => setTimeout(r, 80)); return true; })()`);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await ev(STUB);
        await ev(`window.__m.add('ak', 'A', 6, { sleeping: false, session_id: 'ak-sid' }); window._coralSetLiveSessions(Object.values(window.__m.agents).map(a => window.__m.entry(a))); localStorage.setItem('coral-live-view-mode', 'chat'); true`);
        await select('ak');
        await waitFor(`window.__rendered && window.__rendered().length >= 3`, 'the chat', 15000);
        await row({ working: true }); await ev(framesJs(3));
        const read = () => ev(`(() => { const t = document.getElementById('command-input'); const cs = getComputedStyle(t); return { ox: cs.overflowX, sw: t.scrollWidth, cw: t.clientWidth }; })()`);
        for (const [w, mobile] of [[1280, false], [700, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile }); await ev(framesJs(3));
            for (const [label, ph, text] of [['empty', 'Message coral-hub\u2026', ''], ['short', 'Message coral-hub, @ to mention a file, or paste an image', 'hello'], ['long word', 'Message coral-hub\u2026', 'x'.repeat(400)], ['long lines', 'Message coral-hub\u2026', 'a long line of words that wraps '.repeat(30)]]) {
                await ev(`(() => { const t = document.getElementById('command-input'); t.placeholder = ${JSON.stringify(ph)}; t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                await ev(framesJs(2));
                const r = await read();
                assert.equal(r.ox, 'hidden', `${w} ${label}: the message box does not scroll sideways (overflow-x ${r.ox})`);
                assert.ok(r.sw <= r.cw, `${w} ${label}: nothing in the message box is wider than the box (${r.sw} > ${r.cw})`);
            }
        }
        console.log('\nPASS The chat message box never scrolls sideways');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
