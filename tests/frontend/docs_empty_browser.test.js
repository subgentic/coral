// #23424: the bundled illustrated guide stays available in Docs even if the agent-docs API has no topics.
// 390 and 1280 px; /api/agent-docs is stubbed to answer an empty list. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => { const R = window.fetch; window.fetch = (u, o) => /\\/api\\/agent-docs(\\?|$)/.test(String(u && u.url || u)) ? Promise.resolve(new Response('[]', { headers: { 'content-type': 'application/json' } })) : R(u, o); return true; })()`);
            await ev(`window.switchNavTab('docs'); true`);
            await waitFor(`!!document.querySelector('#docs-nav-list [data-doc="coral-guide"]')`, `${w}: bundled guide remains available`, 8000);
            assert.equal(await ev(`document.querySelectorAll('#docs-nav-list [data-doc]').length`), 1, 'only the bundled guide is listed');
            await ev(`document.querySelector('#docs-nav-list [data-doc="coral-guide"]').click();true`);
            await waitFor(`document.querySelector('#docs-content h1')?.textContent.includes('Getting started with Coral')`, `${w}: bundled guide opens`, 10000);
        }
        console.log('PASS Docs with no API topics retains the bundled guide at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
