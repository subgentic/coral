// Task #27802 (the Operator): a click on a team's name expands the team and opens its Orchestrator, found by role, not by row order or a pin; with no Orchestrator the first awake agent opens. The chevron alone folds.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs, coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-status-folded');` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => {
            await import((window.__coralStatic || '/static/') + 'status_groups.js');
            window.__m.agents = {};
            window.__opened = [];
            window.selectLiveSession = async (name) => { const s = T.state.liveSessions.find(x => x.name === name); window.__opened.push((s || {}).display_name); T.state.currentSession = { ...s, type: 'live' }; };
            // DevOps is pinned and listed first; the Orchestrator is a later row. The second team has no Orchestrator.
            for (const [t, names] of [['atlas-team', ['DevOps Engineer', 'Orchestrator', 'Reviewer']], ['solo-team', ['Sleepy', 'Worker']]]) names.forEach((n, i) => window.__m.add(t.slice(0, 3) + i, n[0], 3, { sleeping: n === 'Sleepy', display_name: n, board_project: t, board_is_orchestrator: n === 'Orchestrator' ? true : false }));
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-sonnet-5-5', summary: 'x' }));
            const dev = T.state.liveSessions.find(s => s.display_name === 'DevOps Engineer'); T.state.settings.pinned_agents = JSON.stringify([{ team: dev.board_project, id: dev.session_id }]);
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true;
        })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 2 && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, 'two teams', 6000);
        const click = (team, sel) => ev(`[...document.querySelectorAll('.desktop-team-row')].find(r => r.querySelector('.desktop-team-toggle').dataset.team === '${team}').querySelector('${sel}').click(); true`);
        const isOpen = team => ev(`!![...document.querySelectorAll('.desktop-team-row')].find(r => r.querySelector('.desktop-team-toggle').dataset.team === '${team}').querySelector('.desktop-team-agents')`);
        // The name and the status line open the Orchestrator and leave the fold state alone; only the chevron expands or folds (Operator, task #27857).
        assert.equal(await isOpen('atlas-team'), false, 'the team starts folded');
        await click('atlas-team', '.desktop-team-toggle');
        await waitFor(`window.__opened.length === 1`, 'the click opened an agent', 4000);
        assert.deepEqual(await ev(`window.__opened`), ['Orchestrator'], 'the name opens the Orchestrator, not the pinned first row');
        await ev(framesJs(3));
        assert.equal(await isOpen('atlas-team'), false, 'and leaves a folded team folded');
        await click('atlas-team', '.desktop-team-pulse-line');
        await waitFor(`window.__opened.length === 2`, 'the status line opened an agent', 4000);
        assert.equal(await ev(`window.__opened[1]`), 'Orchestrator', 'the status line opens the Orchestrator too');
        await ev(framesJs(3));
        assert.equal(await isOpen('atlas-team'), false, 'and leaves the team folded');
        await click('atlas-team', '.desktop-team-fold');
        await waitFor(`!!document.querySelector('.desktop-team-agents')`, 'the chevron expands', 4000);
        assert.equal(await ev(`window.__opened.length`), 2, 'the chevron opens no agent');
        await click('atlas-team', '.desktop-team-toggle');
        await waitFor(`window.__opened.length === 3`, 'a click on an open team', 4000);
        await ev(framesJs(3));
        assert.equal(await isOpen('atlas-team'), true, 'the name never folds an open team');
        await click('atlas-team', '.desktop-team-fold');
        await waitFor(`!document.querySelector('.desktop-team-agents')`, 'the chevron folds', 4000);
        assert.equal(await ev(`window.__opened.length`), 3, 'the chevron opens no agent');
        // Nothing but a direct click on DevOps Engineer's row selects it: live updates, a pin change, a team expand and a sidebar refresh leave the Orchestrator selected.
        await click('atlas-team', '.desktop-team-fold');
        await waitFor(`!!document.querySelector('.desktop-team-agents')`, 'reopened', 4000);
        const before = await ev(`window.__opened.length`);
        await ev(`(async () => {
            const dev = T.state.liveSessions.find(s => s.display_name === 'DevOps Engineer');
            for (let i = 0; i < 3; i++) { T.state.liveSessions = T.state.liveSessions.map(s => ({ ...s, summary: 'tick ' + i })); T.render.renderLiveSessions(T.state.liveSessions); await ${framesJs(2)}; }
            T.state.settings.pinned_agents = '[]'; T.render.renderLiveSessions(T.state.liveSessions); await ${framesJs(2)};
            T.state.settings.pinned_agents = JSON.stringify([{ team: dev.board_project, id: dev.session_id }]); T.render.renderLiveSessions(T.state.liveSessions); return true;
        })()`);
        await ev(framesJs(4));
        assert.equal(await ev(`window.__opened.length`), before, 'live updates and pin changes select no agent');
        assert.equal(await ev(`T.state.currentSession.display_name`), 'Orchestrator', 'the Orchestrator stays selected');
        await click('solo-team', '.desktop-team-toggle');
        await waitFor(`window.__opened.length === 4`, 'a team with no Orchestrator opens an agent', 4000);
        assert.equal(await ev(`window.__opened[3]`), 'Worker', 'the first awake agent opens when there is no Orchestrator');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
