// A Docs list that arrives after the reader has left Docs does not take the screen back (task #27383): on a slower machine the reader opened Docs, went back to the agent's chat
// before the list had loaded, and the list's arrival opened Docs' first table (1280) over the chat, which was hidden again. 1280 and 390 px, a real page (agents by the in-page mock).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    // the Docs list request waits until the suite lets it go
    const HOLD = `(() => { const real = window.fetch; window.__docsHeld = []; window.fetch = (url, ...rest) => /\\/api\\/agent-docs$/.test(String(url?.url || url)) ? new Promise(res => window.__docsHeld.push(() => res(real(url, ...rest)))) : real(url, ...rest); return true; })()`;
    const shown = `JSON.stringify({ tab: document.body.dataset.navTab, live: getComputedStyle(document.getElementById('live-session-view')).display, docs: getComputedStyle(document.getElementById('docs-view')).display, table: getComputedStyle(document.getElementById('group-table-view')).display, path: location.pathname })`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('jl', 'jl', 20, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('jl', 'claude', 'jl-id', 'local'); true`);
            await waitFor(`getComputedStyle(document.getElementById('live-session-view')).display !== 'none' && document.querySelectorAll('#live-history-messages .chat-bubble').length > 0`, at + 'the chat', 8000);
            await ev(HOLD);
            await ev(`window.switchNavTab('docs'); true`);
            await waitFor(`window.__docsHeld.length > 0`, at + 'the Docs list asked for', 8000);
            await ev(`window.switchNavTab('agents'); Promise.resolve(window.matchMedia('(max-width: 700px)').matches ? window.selectLiveSession('jl', 'claude', 'jl-id', 'local') : 0).then(() => true)`);
            await waitFor(`getComputedStyle(document.getElementById('live-session-view')).display !== 'none'`, at + 'the chat is back', 8000);
            await ev(`window.__docsHeld.splice(0).forEach(go => go()); true`);
            await ev(framesJs(4, 400)); // the list has arrived and been drawn
            const now = JSON.parse(await ev(shown));
            if (now.live === 'none' || now.tab !== 'agents') problems.push(`${at}Docs' list arrived after the reader went back to the agent and took the screen: ${JSON.stringify(now)}`);
            // Docs opened again shows its list (and on a wide screen its first table), as before
            await ev(`window.switchNavTab('docs'); true`);
            await waitFor(`getComputedStyle(document.getElementById('docs-view')).display !== 'none' || getComputedStyle(document.getElementById('group-table-view')).display !== 'none'`, at + 'Docs shows again', 8000);
            if (!mobile) await waitFor(`getComputedStyle(document.getElementById('group-table-view')).display !== 'none'`, at + "Docs' first table on a wide screen", 8000);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], problems.join('\n'));
    console.log('PASS a Docs list that arrives after the reader left Docs keeps the chat on screen');
})().catch(e => { console.error(e); process.exit(1); });
