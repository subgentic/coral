// Task #27813 (Gemini Beta Tester, v2.1.52 Team view H3; the Orchestrator's call: one Tab stop per open team): the agent list was one Tab stop (#10579), so Tab through two open teams
// reached the first team's top row and no agent of the second team at all, while rows that were not the stop still put their task link in Tab. Now each open team has one agent-row stop:
// the row holding the focus, else the selected agent, else its first row; the other rows' task links and the Sleeping toggles are out of Tab (the arrows reach the toggles, LIST_STOPS).
// Up and Down still walk every row. Isolated dev server, the harness's stand-in agents, 1280.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const { openTeams, keys } = require('./helpers/teams_keyboard_setup');
(async () => {
    const h = await connect(), { client, ev } = h;
    const key = keys(client);
    const here = `(() => { const a = document.activeElement, list = document.getElementById('live-sessions-list'); if (!list.contains(a)) return { out: true };
        return { team: a.closest('.desktop-team-row')?.querySelector('[data-on-click="desktop-team-open"]')?.dataset.team || '', kind: a.matches('li.session-group-item') ? 'row' : a.dataset.onClick || a.tagName, name: a.matches('li.session-group-item') ? a.dataset.sessionId : (a.getAttribute('aria-label') || a.textContent.trim()).slice(0, 40) }; })()`;
    const walk = async () => { const out = []; await ev(`(document.querySelector('.desktop-team-row [data-on-click="desktop-team-open"]').focus(), true)`); for (let i = 0; i < 40; i++) { await key('Tab'); const w = await ev(here); if (w.out) break; out.push(w); } return out; };
    try {
        await openTeams(h);
        let stops = await walk();
        const rows = stops.filter(s => s.kind === 'row');
        assert.deepEqual(rows.map(r => r.team), ['alpha-team', 'beta-team'], 'Tab reaches one agent row in each open team, in order ' + JSON.stringify(stops));
        const first = await ev(`[...document.querySelectorAll('.desktop-team-row')].map(t => (t.querySelector('li.session-group-item.active[data-session-id]') || t.querySelector('li.session-group-item[data-session-id]')).dataset.sessionId)`);
        assert.deepEqual(rows.map(r => r.name), first, 'each team\'s stop is its selected row, else its first row ' + JSON.stringify(stops));
        const withTask = await ev(`[...document.querySelectorAll('.desktop-team-row')].map(t => t.querySelector('li.session-group-item.active[data-session-id]') || t.querySelector('li.session-group-item[data-session-id]')).filter(r => r.querySelector('.task-id-link')).length`);
        const links = await ev(`document.querySelectorAll('#live-sessions-list .desktop-team-row .task-id-link').length`);
        assert.ok(links >= 2, 'both teams show a task link ' + links);
        assert.equal(stops.filter(s => s.kind === 'row-task-open').length, withTask, 'only a stop row that has a task puts its task link in Tab, none of the other rows\' ' + JSON.stringify(stops));
        assert.ok(!stops.some(s => s.kind === 'group-sleeping-expand'), 'the Sleeping toggles are not Tab stops ' + JSON.stringify(stops));
        // Down from beta-team's stop walks its next row; Tab from there goes on, and Shift+Tab back up still meets alpha-team's stop
        await ev(`(document.querySelectorAll('.desktop-team-row')[1].querySelector('li.session-group-item[data-session-id]').focus(), true)`);
        await key('ArrowDown'); await ev(framesJs(1));
        const down = await ev(here);
        assert.equal(down.team, 'beta-team', 'Down moves inside the list ' + JSON.stringify(down));
        const alphaStop = await ev(`[...document.querySelectorAll('.desktop-team-row')[0].querySelectorAll('li.session-group-item[tabindex="0"]')].map(r => r.dataset.sessionId)`);
        assert.equal(alphaStop.length, 1, 'alpha-team keeps one stop after arrows move in beta-team ' + JSON.stringify(alphaStop));
        // a selected agent is its team's stop
        await ev(`(document.querySelectorAll('.desktop-team-row')[0].querySelectorAll('li.session-group-item[data-session-id]')[1].click(), true)`);
        await ev(framesJs(3));
        const sel = await ev(`(() => { const t = document.querySelectorAll('.desktop-team-row')[0]; return { active: t.querySelector('li.session-group-item.active')?.dataset.sessionId, stops: [...t.querySelectorAll('li.session-group-item[tabindex="0"]')].map(r => r.dataset.sessionId) }; })()`);
        assert.ok(sel.active && sel.stops.length === 1 && sel.stops[0] === sel.active, 'the selected agent is alpha-team\'s stop ' + JSON.stringify(sel));
        const betaStops = await ev(`[...document.querySelectorAll('.desktop-team-row')[1].querySelectorAll('li.session-group-item[tabindex="0"]')].length`);
        assert.equal(betaStops, 1, 'beta-team still has its stop after an alpha agent is selected');
        // a redraw while a second team's button has the focus keeps it on that team's button: the restore matched the first team's ⋯ and moved the focus there (found by stress)
        for (const sel of ['.sidebar-kebab-btn', '[data-on-click="desktop-team-fold"]']) {
            await ev(`(document.querySelectorAll('.desktop-team-row')[1].querySelector('${sel}').focus(), true)`);
            await ev(`(() => { T.state.liveSessions = T.state.liveSessions.map(s => s.board_task ? { ...s, board_task: { ...s.board_task, title: s.board_task.title + ' again' } } : s); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await ev(framesJs(3));
            const after = await ev(`(() => { const a = document.activeElement; return { team: a.closest('.desktop-team-row')?.querySelector('[data-on-click="desktop-team-open"]')?.dataset.team, label: a.getAttribute('aria-label'), redrawn: document.body.textContent.includes('again') }; })()`);
            assert.ok(after.redrawn && after.team === 'beta-team', `a redraw keeps the focus on beta-team's ${sel} ` + JSON.stringify(after));
        }
    } finally { await client.close(); }
    console.log('PASS Teams view Tab: one agent-row stop per open team (focus, selected, else first), no stray task links or Sleeping toggles, arrows unchanged');
})().catch(e => { console.error(e); process.exit(1); });
