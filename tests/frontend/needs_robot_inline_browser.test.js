// #18802 (the Operator, rc4h: "There is a ton of extra white space here. Move the robot to inline and put it all the way on the right with the filters"): the robot ("Copy for an agent") of Needs you is on the header
// row, beside Filters on the same control line, not alone on a row of its own under it; the list starts right under the header. 1440 and 390 px, isolated dev server.
// On a phone the ledger keeps the toolbar behind the title bar's count (#22094, mock v19): the suite opens it with that count first, then measures the same things.
// On the ledger (#22094): Coral's own row (Launch your first team, task #24471) is a ledger row (.nl-row; no other rows are drawn here), and the robot sat in the toolbar's tools after Filters (.nl-toolbar-actions).
// Task #22678 (mock v4, the Orchestrator's ruling): Waiting on you has no robot. The control is now "Kind: All". Since #22925 the shared Inbox bar puts Filters last: Kind stays before it on the same line, with no extra white space.
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await seedNeedsDefaults(Page);
        for (const [label, w, h, mobile] of [['1440', 1440, 900, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const real = window.fetch; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; if (p === '/api/board/projects') return Promise.resolve(Response.json([])); if (p === '/api/settings' && o.method === 'PUT') return Promise.resolve(Response.json({ ok: true })); return real(u, o); };
                window.T.state.settings = { ...window.T.state.settings, inbox_first_team: 'on' }; window.T.state.liveSessions = []; window.T.state.servers = []; window.switchNavTab('hub-inbox'); return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'welcome_items.js').then(m => { m.holdFirstTeam(true); return true; })`); // Coral's one own row (Launch your first team, task #24471), held due whatever this server has
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 1 && !!document.querySelector('#group-table-view .inbox-kind-control > button')`, `${label}: the list and Kind`, 10000);
            if (mobile) { await ev(`document.querySelector('.nl-phone-count').click(); true`); await waitFor(`document.querySelector('#group-table-view .inbox-kind-control > button').getBoundingClientRect().width > 0`, `${label}: the count opens the toolbar`, 5000); }
            await new Promise(r => setTimeout(r, 600)); // sleep-ok: settle
            // with the two tabs on a phone, the tabs have row one and More ends the controls row under them (mock v3, #19904)
            const g = await ev(`(() => { const rb = e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; }; const row = document.querySelector('#group-table-view .list-bar-search-row'), robot = document.querySelector('#group-table-view .inbox-kind-control > button'), list = document.querySelector('#group-table-view .inbox-needs-results');
                const filters = row.querySelector('#inbox-needs-toggle'), companion = innerWidth < 768 ? row.querySelector('.nl-show-tasks > button') : filters; return { row: rb(row), robot: rb(robot), list: rb(list), inRow: row.contains(robot), inline: Math.abs(rb(robot).t-rb(companion).t)<6 && (innerWidth < 768 ? rb(robot).l>=rb(companion).r-1 : rb(robot).r<=rb(filters).l+1), filtersLast: rb(filters).t >= rb(robot).t - 1 && rb(filters).r <= rb(row).r + 1 }; })()`);
            assert.ok(g.inRow, `${label}: Kind (was the robot, #20203) is in the header row: ${JSON.stringify(g)}`);
            assert.ok(g.robot.t >= g.row.t - 1 && g.robot.b <= g.row.b + 1, `${label}: inside the header: ${JSON.stringify(g)}`);
            assert.ok(g.inline && g.filtersLast, `${label}: Kind shares its control line (Show tasks on phone; before Filters on desktop), Filters stays last: ${JSON.stringify(g)}`);
            assert.ok(g.list.t - g.row.b < 100, `${label}: the list starts under the header, no gap for a row of its own: ${g.list.t - g.row.b} px`);
        }
        console.log('PASS needs_robot_inline_browser');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
