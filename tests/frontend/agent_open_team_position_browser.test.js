// #27159. Holding only the index lets a shorter team move the open header.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1250, y: 950 });
        await ev(`(async () => {
            const root = window.__coralStatic || '/static/';
            const { importOnce } = await import(root + 'import_once.js');
            const { pick } = await importOnce('./active_teams.js');
            const { quickPick } = await import(root + 'group_cards.js');
            const state = window.__qaState;
            for (const k of ['coral-teams-show-all', 'coral_collapsed_groups']) localStorage.removeItem(k);
            localStorage.setItem('coral-group-team', 'true');
            window.switchNavTab('agents');
            state.settings.group_order = '[]';
            state.selectedTeam = ''; state.currentSession = null; state.atWelcome = false;
            const teams = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
            const rows = order => teams.flatMap(team => Array.from({ length: team === 'alpha' ? 3 : team === 'beta' ? 2 : 1 }, (_, i) => ({
                session_id: team + i, name: team + i, agent_type: 'claude', working_directory: '/tmp/' + team,
                board_project: team, sleeping: false, last_message: { role: 'agent', text: order[0], at: new Date(Date.now() - order.indexOf(team) * 3600000).toISOString() }
            })));
            // Desktop defaults to Teams (#27886): read desktop team rows and expand them so alpha (3 agents) is taller than epsilon (1 agent).
            const rowsEl = () => [...document.querySelectorAll('#live-sessions-list li.desktop-team-row')];
            window.cards = () => rowsEl().map(r => ({ key: r.querySelector('[data-on-click="desktop-team-open"]').dataset.team, y: Math.round(r.getBoundingClientRect().top), height: r.offsetHeight }));
            window.reorder = () => {
                state.currentSession = { type: 'live', session_id: 'beta0', name: 'beta0' };
                window._coralSetLiveSessions(rows([...teams].reverse()));
            };
            window.sleepingTeams = () => {
                const entries = ['@remote/other', 'beta'].map((key, i) => [key, [{ session_id: 'beta0', server: i ? 'local' : 'remote', sleeping: true }]]);
                return [quickPick(entries), pick(entries)].map(list => list.map(([key]) => key));
            };
            window._coralSetLiveSessions(rows(teams));
            return true;
        })()`);
        await waitFor("cards().map(c => c.key).join() === 'alpha,beta,gamma,delta,epsilon'", 'five teams in activity order');
        await ev(`(() => { for (let b; (b = document.querySelector('#live-sessions-list .desktop-team-fold[aria-expanded="false"]')); ) b.click(); document.activeElement?.blur(); return true; })()`);
        await ev(framesJs(3));
        const before = await ev('cards()');
        assert.ok(before[0].height > before[4].height && before[4].height > 0, JSON.stringify(before));
        await ev('reorder(); true');
        await ev(framesJs(3));
        const after = await ev('cards()');
        assert.deepEqual({
            order: after.map(c => c.key), shift: after.find(c => c.key === 'beta').y - before[1].y,
            asleep: await ev('sleepingTeams()')
        }, { order: ['alpha', 'beta', 'epsilon', 'delta', 'gamma'], shift: 0, asleep: [['beta'], ['beta']] });
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
