// Task #26652 (QA's SHOULD on #26576): the first draw of the Teams view and the Agents list, before active_teams.js has arrived, leaves out an all-asleep team, but never the team the person has open
// (the selected team, or the team of the open agent): it must not blink out. active_teams.js is held for the whole check, so only that first draw is looked at; released, the Asleep row appears. At 1280
// for the desktop Teams view and the Agents list grouped by team. With Show asleep teams on, the first draw already lists the asleep team (task #26709).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { safePaused } = require('./helpers/paused');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const { alone } = require('./helpers/bundle_files'); // modules merged into one file (task #27434)
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Fetch } = client;
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    try {
        await Page.enable();
        // Both layouts must request the lazy module, including a URL loaded by
        // the previous navigation. A cached response cannot exercise Fetch hold.
        await client.Network.enable();
        await client.Network.setCacheDisabled({ cacheDisabled: true });
        const views = [
            ['teams', 1280, 900, false, `[...document.querySelectorAll('#live-sessions-list .desktop-team-row .desktop-team-head strong')].map(e => e.textContent.trim())`, '#live-sessions-list .desktop-team-row'],
            ['phone-teams', 390, 844, true, `[...document.querySelectorAll('#mobile-session-list .desktop-team-row .desktop-team-head strong')].map(e => e.textContent.trim())`, '#mobile-session-list .desktop-team-row'],
        ];
        await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
        let held = [], hold = true;
        await Page.addScriptToEvaluateOnNewDocument({ source: alone('active_teams.js') });
        // One handler across navigations: a previous layout must not release the
        // next layout's request before its first-draw assertions run.
        safePaused(client, e => { if (hold) held.push(e.requestId); else return Fetch.continueRequest({ requestId: e.requestId }); });
        for (const [mode, width, height, mobile, names, rowSel] of views) {
            const added = await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-teams-show-all');` });
            held = []; hold = true;
            await Fetch.enable({ patterns: [{ urlPattern: '*/active_teams.js*', requestStage: 'Request' }] });
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const draw = async (extra) => {
                await ev(`(() => { const m = window.__m; m.agents = {};
                    m.add('alpha-orch', 'A', 3, { sleeping: false, board_project: 'alpha', board_is_orchestrator: true, display_name: 'Orchestrator' });
                    m.add('beta-orch', 'B', 3, { sleeping: true, board_project: 'beta', board_is_orchestrator: true, display_name: 'Orchestrator' });
                    T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a));
                    T.state.selectedTeam = null; T.state.currentSession = null; ${extra}
                    T.render.renderLiveSessions(T.state.liveSessions); window.syncMobileAgentList?.(); return true; })()`);
                await waitFor(`document.querySelectorAll('${rowSel}').length >= 1`, mode + ': the list is drawn', 6000);
                return ev(names);
            };
            check(JSON.stringify(await draw('')) === JSON.stringify(['alpha']), mode + ': first draw, nothing open: only the team with an awake agent: ' + JSON.stringify(await ev(names)));
            const sel = await draw(`T.state.selectedTeam = 'beta';`);
            check(sel.includes('beta') && sel.includes('alpha'), mode + ': first draw, beta is the selected team: it stays listed: ' + JSON.stringify(sel));
            const cur = await draw(`T.state.currentSession = T.state.liveSessions.find(s => s.board_project === 'beta');`);
            check(cur.includes('beta') && cur.includes('alpha'), mode + ': first draw, the open agent is in beta: it stays listed: ' + JSON.stringify(cur));
            await ev(`localStorage.setItem('coral-teams-show-all', 'true'); true`); // task #26709: Show asleep teams on, the first draw already has the asleep team (no flash-in when active_teams.js arrives)
            const all = await draw('');
            check(all.includes('beta') && all.includes('alpha'), mode + ': first draw, Show asleep teams on: the asleep team is already listed: ' + JSON.stringify(all));
            await ev(`localStorage.removeItem('coral-teams-show-all'); true`);
            check(held.length > 0, mode + ': active_teams.js was held, so only the first draw was looked at');
            hold = false; for (const id of held) await Fetch.continueRequest({ requestId: id }).catch(() => {});
            await Fetch.disable();
            await Page.removeScriptToEvaluateOnNewDocument({ identifier: added.identifier });
        }
        assert.deepEqual(found, [], found.join('\n'));
        console.log('PASS the first draw keeps the selected team and the team of the open agent (Teams view and Agents list)');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
