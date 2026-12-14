// The phone drawer's Teams rows count the agents awake, as the agent list's team header does (task #22343, from beta walk B: lantern-crew said 4 in the 390 drawer while all four slept and the list said 0;
// the Operator's rule from task #22328: "count only the awake agents"). An agent asleep with a chip that needs a hand (here Ended) is a row in the list and is counted; one folded into "N sleeping agents" is not.
// A team with no awake agent shows no count, as a team with no agents always has. Drives Chrome over CDP through agent_view_harness.js at 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`(() => { const m = window.__m;
            for (const n of ['lc-1', 'lc-2', 'lc-3', 'lc-4']) m.add(n, n.toUpperCase(), 1, { sleeping: true, board_project: 'lantern-crew' });
            m.add('np-awake', 'NA', 1, { sleeping: false, board_project: 'nova-pilot' });
            m.add('np-ended', 'NE', 1, { sleeping: true, sleep_reason: 'agent_exited', board_project: 'nova-pilot' });
            for (const n of ['np-nap1', 'np-nap2']) m.add(n, n.toUpperCase(), 1, { sleeping: true, board_project: 'nova-pilot' });
            return true; })()`);
        await waitFor(`window._coralGetLiveSessions().length >= 8`, 'the eight agents', 8000);
        await ev(`window.__realFetch = window.__realFetch || window.fetch; window.fetch = (u, o) => String(u).includes('/api/board/projects') ? Promise.resolve(new Response(JSON.stringify([{ board_id: 'lantern-crew' }, { board_id: 'nova-pilot' }]), { status: 200, headers: { 'Content-Type': 'application/json' } })) : window.__realFetch(u, o); true`);
        await waitFor(`[...document.querySelectorAll('.phone-menu-btn')].some(b => b.getClientRects().length > 0)`, 'the ☰ is on screen', 8000);
        await ev(`[...document.querySelectorAll('.phone-menu-btn')].find(b => b.getClientRects().length > 0).click(); true`);
        // lantern-crew, all asleep, is behind the Asleep row (task #26576): one tap lists it
        await waitFor(`!!document.querySelector('#nav-more-menu:not([hidden]) .nav-drawer-teams-all')`, 'the Asleep row in the drawer', 8000);
        await ev(`document.querySelector('#nav-more-menu .nav-drawer-teams-all').click(); true`);
        await waitFor(`document.querySelectorAll('#nav-more-menu:not([hidden]) .nav-drawer-teams .nav-drawer-folder').length === 3`, 'the two teams and the row in the drawer', 8000);
        const rows = await ev(`Object.fromEntries([...document.querySelectorAll('#nav-more-menu .nav-drawer-teams .nav-drawer-folder')].map(b => [b.querySelector('.nav-drawer-label').textContent.trim(), { count: b.querySelector('.nav-drawer-count')?.textContent || '', name: b.getAttribute('aria-label') || '' }]))`);
        assert.equal(rows['lantern-crew']?.count, '', 'lantern-crew, all four asleep, shows no count: ' + JSON.stringify(rows));
        assert.equal(rows['nova-pilot']?.count, '2', 'nova-pilot counts its awake agent and its Ended one, not the two folded asleep: ' + JSON.stringify(rows));
        assert.equal(rows['nova-pilot']?.name, 'nova-pilot, 2 awake agents', 'the spoken count says awake: ' + JSON.stringify(rows));
        console.log('PASS the phone drawer team rows count the agents awake');
    } finally { await client.close(); }
})().catch(e => { console.error(e.stack || e.message); process.exitCode = 1; });
