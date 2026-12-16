// Task #26576 (the Operator, live v2.1.46/47: "Teams mode view in agent tab is showing teams that are asleep"): a team whose members are all asleep is not listed among the working teams; one folded
// row "1 asleep team" / "N asleep teams" holds them, one click opens it. A team with an awake agent stays up top, its asleep members still asleep in its row. An all-archived team is not listed at all.
// 1280: the desktop Teams view. 390: the phone drawer's Teams list. 44 px targets for the row.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-teams-show-all');` });
        const seed = `(async () => {
            window.__m.agents = {};
            window.__m.add('alpha-orch', 'A', 3, { sleeping: false, board_project: 'alpha', board_is_orchestrator: true, display_name: 'Orchestrator' });
            window.__m.add('alpha-w1', 'B', 3, { sleeping: true, board_project: 'alpha', display_name: 'Worker one' });
            window.__m.add('bravo-orch', 'C', 3, { sleeping: true, board_project: 'bravo', board_is_orchestrator: true, display_name: 'Orchestrator' });
            window.__m.add('bravo-w1', 'D', 3, { sleeping: true, board_project: 'bravo', display_name: 'Worker one' });
            window.__m.add('cargo-orch', 'E', 3, { sleeping: false, archived: true, board_project: 'cargo', board_is_orchestrator: true, display_name: 'Orchestrator' });
            window.__m.add('cargo-w1', 'F', 3, { sleeping: true, archived: true, board_project: 'cargo', display_name: 'Worker one' });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a) }));
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed'); return true;
        })()`;

        // ── 1280: the desktop Teams view
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(seed);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length >= 1`, 'Teams renders', 5000);
        await ev(framesJs(6));
        const names = `[...document.querySelectorAll('#live-sessions-list .desktop-team-row .desktop-team-head strong')].map(e => e.textContent.trim())`;
        check(JSON.stringify(await ev(names)) === JSON.stringify(['alpha']), '1280: only the team with an awake agent is listed: ' + JSON.stringify(await ev(names)));
        const row = await ev(`(() => { const r = document.querySelector('#live-sessions-list .teams-asleep-row button'); return r ? { text: r.textContent.trim(), exp: r.getAttribute('aria-expanded') } : null; })()`);
        check(row && row.text === '1 asleep team' && row.exp === 'false', '1280: one folded row "1 asleep team": ' + JSON.stringify(row));
        check(await ev(`!document.getElementById('live-sessions-list').textContent.includes('cargo')`), '1280: the all-archived team is not listed');
        check(await ev(`(() => { const t = document.querySelector('.desktop-team-row'); return !!t && t.querySelector('.desktop-team-count').textContent.trim() === '1'; })()`), '1280: the awake team says 1 awake agent');
        await shot('asleep-teams-folded-1280');
        if (row) {
            const area = await ev(`(() => { const h = document.querySelector('#live-sessions-list .teams-asleep-row button'); return (${TOUCH_AREA})(h); })()`);
            check(area.h >= 43.5, '1280: the Asleep row is a 44 px target, was ' + area.h);
            await ev(`document.querySelector('#live-sessions-list .teams-asleep-row button').click(); true`);
            await waitFor(`${names}.length === 2`, 'one click opens the Asleep group', 5000).catch(() => {});
            check(JSON.stringify(await ev(names)) === JSON.stringify(['alpha', 'bravo']), '1280: the Asleep group opens to bravo, after alpha: ' + JSON.stringify(await ev(names)));
            await ev(framesJs(4)); await shot('asleep-teams-open-1280');
        }

        // ── 390: the phone drawer's Teams list
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(seed);
        await ev(`window.__realFetch = window.__realFetch || window.fetch; window.fetch = (u, o) => String(u).includes('/api/board/projects') ? Promise.resolve(new Response(JSON.stringify(['alpha', 'bravo'].map(b => ({ board_id: b }))), { status: 200, headers: { 'Content-Type': 'application/json' } })) : window.__realFetch(u, o); true`);
        await waitFor(`[...document.querySelectorAll('.phone-menu-btn')].some(b => b.getClientRects().length > 0)`, 'the ☰ is on screen', 8000);
        await ev(`[...document.querySelectorAll('.phone-menu-btn')].find(b => b.getClientRects().length > 0).click(); true`);
        await waitFor(`!!document.querySelector('#nav-more-menu.nav-drawer:not([hidden])')`, 'the drawer opens', 5000);
        await waitFor(`document.querySelectorAll('#nav-more-menu .nav-drawer-teams .nav-drawer-folder').length >= 1`, 'the teams are listed', 8000);
        const pt = () => ev(`[...document.querySelectorAll('#nav-more-menu .nav-drawer-teams .nav-drawer-folder .nav-drawer-label')].map(l => l.textContent.trim().replace(/ ·.*/, ''))`);
        await waitFor(`!!document.querySelector('#nav-more-menu .nav-drawer-teams-all')`, 'the Asleep row is drawn at three teams', 4000).catch(() => {});
        let t = await pt();
        check(JSON.stringify(t.filter(x => !/asleep|Show/i.test(x))) === JSON.stringify(['alpha']), '390: only alpha is listed: ' + JSON.stringify(t));
        const prow = await ev(`(() => { const r = document.querySelector('#nav-more-menu .nav-drawer-teams-all'); return r ? { text: r.textContent.trim(), exp: r.getAttribute('aria-expanded'), h: r.getBoundingClientRect().height } : null; })()`);
        check(prow && /1 asleep team/.test(prow.text) && prow.exp === 'false', '390: one folded Asleep row: ' + JSON.stringify(prow));
        check(prow && prow.h >= 43.5, '390: the Asleep row is a 44 px target: ' + (prow && prow.h));
        await shot('asleep-teams-folded-390');
        assert.equal(found.length, 0, '\n' + found.join('\n'));
        console.log('PASS asleep teams are one folded Asleep group at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.log(e.message); process.exitCode = 1; });
