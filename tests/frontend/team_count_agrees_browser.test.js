// The team header's count is its agents awake (task #22328, the Operator: "Lets just count only the awake agents"; it was the members awake or asleep, #17536 round 2). A team of three awake agents and four asleep
// (up to three asleep stay rows, #10062, so four are what folds into the sleeping line): the header says 3 and the sleeping line says 4 sleeping agents, so the sleeping line is what accounts for the rows that are not shown. 1280 and 390 px; mocked list on the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, list] of [[1280, 800, false, '#live-sessions-list'], [390, 844, true, '#mobile-session-list']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { for (const n of ['a1', 'a2', 'a3']) window.__m.add(n, n.toUpperCase(), 2, { sleeping: false, board_project: 'count-team' }); for (const n of ['z1', 'z2', 'z3', 'z4']) window.__m.add(n, n.toUpperCase(), 2, { sleeping: true, board_project: 'count-team' }); window.T.render.renderLiveSessions(window.T.state.liveSessions); return true; })()`);
            if (mobile) {
                await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
                await waitFor(`!!document.querySelector('${list} .session-group-count') && !!document.querySelector('${list} .sleeping-summary-row')`, `${w}: the team and its sleeping line`, 8000);
                const r = await ev(`({ count: document.querySelector('${list} .session-board-card .session-group-count').textContent.trim(), rows: document.querySelectorAll('${list} .session-board-card .session-group-item:not(.sleeping)').length, sleeping: document.querySelector('${list} .sleeping-summary-label').textContent.trim() })`);
                assert.equal(r.count, '3', `${w}: the header counts the team's agents awake (task #22328): ` + JSON.stringify(r));
                assert.equal(r.rows, 3, `${w}: three awake rows drawn: ` + JSON.stringify(r));
                assert.equal(r.sleeping, '4 sleeping agents', `${w}: and the sleeping line the rest: ` + JSON.stringify(r));
            } else {
                // Desktop Teams (#27886): team row shows awake count (.desktop-team-count); expanding reveals 3 awake rows and Sleeping 4.
                await waitFor(`!!document.querySelector('${list} .desktop-team-row .desktop-team-count')`, `${w}: desktop team row and awake count`, 8000);
                await ev(`(() => { const b = document.querySelector('${list} .desktop-team-fold[data-team="count-team"]'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
                await waitFor(`!!document.querySelector('${list} .desktop-team-row .sleeping-summary-row')`, `${w}: expanded desktop team sleeping line`, 8000);
                const r = await ev(`({ count: document.querySelector('${list} .desktop-team-row .desktop-team-count').textContent.trim(), rows: document.querySelectorAll('${list} .desktop-team-row .session-group-item:not(.sleeping)').length, sleeping: document.querySelector('${list} .desktop-team-row .sleeping-summary-row').textContent.replace(/\\s+/g, ' ').trim() })`);
                assert.equal(r.count, '3', `${w}: the desktop team header counts the agents awake (task #22328): ` + JSON.stringify(r));
                assert.equal(r.rows, 3, `${w}: three awake rows drawn: ` + JSON.stringify(r));
                assert.equal(r.sleeping, 'Sleeping 4', `${w}: and the sleeping line the rest: ` + JSON.stringify(r));
            }
        }
        console.log('PASS');
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
