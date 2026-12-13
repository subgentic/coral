// A phone's team page says what waits for the person (#15185, Beta walk 6 H5; the #15163 decision): the team's Needs you count in the bar beside the title, a 44 px target that opens the Needs you tab; none when nothing
// waits; the tab strip keeps the open tab whole (#8149). The question list is a page stub; the team is a real board. 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const boards = [], problems = [], S = `(window.__coralStatic || '/static/')`;
    const api = (method, url, body) => ev(`fetch(${JSON.stringify(url)}, {method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const board = 'team-needs-' + Date.now().toString(36); boards.push(board);
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        assert.equal((await api('POST', `/api/board/${board}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator', session_name: board })).status, 200);
        await ev(`(() => { const ago = m => new Date(Date.now() - m * 60000).toISOString(); window.__asks = [{ board: ${JSON.stringify(board)}, board_label: 'T', kind: 'ask', id: 5, asker: 'Lead', text: '@Operator which design?', at: ago(5) }, { board: ${JSON.stringify(board)}, board_label: 'T', kind: 'ask', id: 6, asker: 'Dev', text: '@Operator delete the table?', at: ago(2) }];
            const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
        await ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
        await ev(`import(${S} + 'nav.js').then(async n => { const r = await import(${S} + 'routes.js'); await n.go(r.parse('/team/${board}/messages')); return true; })`);
        await waitFor(`document.querySelector('#team-tab-needs .team-tab-count')?.textContent === '2'`, 'the attention count on Needs', 12000);
        const badge = await ev(`(() => { const n = document.querySelector('#team-tab-needs .team-tab-count'); const old = document.getElementById('team-page-bar-needs'); return {text:n.textContent, shown:!!n.getClientRects().length, label:document.getElementById('team-tab-needs').getAttribute('aria-label'), oldShown:!!old?.getClientRects().length}; })()`);
        assert.equal(badge.text, '2'); assert.equal(badge.shown, true); assert.match(badge.label, /Needs you 2/); assert.equal(badge.oldShown, false);
        await ev(`document.getElementById('team-tab-needs').click(); true`);
        await waitFor(`document.getElementById('team-tab-needs').getAttribute('aria-selected') === 'true'`, 'Needs opens its attention list', 8000);
        await ev(`window.__asks = []; import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
        await waitFor(`!document.getElementById('team-page-bar-needs')`, 'the count goes when nothing waits', 15000).catch(() => {});
        if (await ev(`!!document.getElementById('team-page-bar-needs')`)) problems.push('the count stays when nothing waits');
    } finally { await removeBoards(ev, boards).catch(() => {}); await client.close(); }
    if (problems.length) { console.error('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('team_phone_needs_count_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
