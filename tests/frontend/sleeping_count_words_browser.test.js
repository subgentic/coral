// One count, the same words, for the same sleeping agents (#10246, left from #10164): after a Coral restart four of a team's agents are asleep (three or fewer are rows, #10062; four fold into the sidebar's line). The sidebar group's folded row and the team page's Agents tab chip both lead with
// "4 sleeping" / "Sleeping 4"; the sidebar adds that they came back asleep after Coral restarted. The mocked live list and the stubbed board status describe the same four agents. 1280 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');
const TEAM = `qa-asleep-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installTP(ev);
        await seed(ev, TEAM);
        await ev(`(() => {
            window.__m.add('lead', 'L', 2, { sleeping: false, board_project: ${JSON.stringify(TEAM)} });
            for (const n of ['dev-a', 'dev-b', 'dev-c', 'dev-d']) window.__m.add(n, n, 2, { sleeping: true, sleep_reason: 'coral_stopped', board_project: ${JSON.stringify(TEAM)} });
            window.T.render.renderLiveSessions(window.T.state.liveSessions); return true; })()`);
        await openDesktopTeams(ev); // #27886: the desktop list is Teams; open the roster
        await waitFor(`!!document.querySelector('#live-sessions-list .sleeping-summary-row .status-head-toggle')`, 'the sidebar summary row', 8000);
        const side = await ev(`[...document.querySelectorAll('#live-sessions-list .sleeping-summary-row .status-head-toggle')].map(e => e.textContent.replace(/\s+/g, ' ').trim())`);
        const explanation = await ev(`[...document.querySelectorAll('#live-sessions-list .sleeping-summary-row .status-head-toggle')].map(e => ({title:e.title,name:e.getAttribute('aria-label')}))`);
        assert.ok(explanation.some(e => /Sleeping 4, all after Coral restarted/.test(e.title) && /Sleeping 4, all after Coral restarted/.test(e.name)), 'the Sleeping fold explains that all four came back asleep after Coral restarted: ' + JSON.stringify(explanation));
        await ev(`(() => { const R = window.fetch.bind(window); window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
            if (url.pathname === '/api/board/${TEAM}/status') { const a = (name, availability, reason) => ({ name, subscriber_id: name, agent_type: 'claude', availability, available: availability === 'available', reason, tasks: [] });
                const agents = [a('lead', 'available', 'Idle'), a('dev-a', 'sleeping', 'Asleep'), a('dev-b', 'sleeping', 'Asleep'), a('dev-c', 'sleeping', 'Asleep'), a('dev-d', 'sleeping', 'Asleep')];
                return Promise.resolve(new Response(JSON.stringify({ agents, summary: { total: 5, available: 1, sleeping: 4 } }), { status: 200, headers: { 'content-type': 'application/json' } })); }
            return R(u, o); }; return true; })()`);
        await openTeam(ev, waitFor, TEAM);
        await ev(`(() => { const t = window.__tp.tabs().find(x => window.__tp.tabLabel(x) === 'Agents'); t.click(); return true; })()`);
        await waitFor(`[...document.querySelectorAll('.filter-menu [role=menuitemcheckbox]')].map(c => (c.querySelector('.more-item-label')?.textContent || c.textContent) + ' ' + (c.querySelector('.menu-item-count')?.textContent || '')).some(t => /Sleeping/.test(t))`, 'the Sleeping choice of the State menu (task #24554)', 8000);
        const chips = await ev(`[...document.querySelectorAll('.filter-menu [role=menuitemcheckbox]')].map(c => (c.querySelector('.more-item-label')?.textContent || c.textContent) + ' ' + (c.querySelector('.menu-item-count')?.textContent || '')).map(t => t.trim())`);
        const chip = chips.find(c => /^Sleeping/.test(c));
        assert.match(chip, /^Sleeping 4$/, 'the chip says Sleeping 4: ' + JSON.stringify(chips));
        assert.ok(side.some(t => /^Sleeping 4$/.test(t)), 'the Teams list\'s Sleeping fold says the same count and word as the State menu (the restart reason is retained in its hover text and accessible name): ' + JSON.stringify(side));
        console.log('PASS the sidebar and the Agents tab say the same about the same four sleeping agents');
    } finally { await removeBoards(ev, [TEAM]).catch(() => { }); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
