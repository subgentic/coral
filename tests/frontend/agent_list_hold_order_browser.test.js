// The Agents list holds its team order while a person is working in it (task #26951, v2.1.48 beta walk M1): with four teams and a chat that is busy, the teams re-sorted by newest message every few seconds,
// so a right-click or a menu landed on another team. The pointer over the list holds the order (each team keeps its y); the sort is applied when the pointer leaves; the open team never moves.
// Drawn from state.liveSessions at 1440 px on an isolated dev server; run_cdp_suites finds it by name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const S = (id, team, at) => ({ session_id: id, name: id, agent_type: 'claude', working_directory: '/tmp/' + team, board_project: team, display_name: id, sleeping: false, last_message: { role: 'agent', text: 'x', at } });
const TEAMS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon']; // five: up to four teams keep the order given and are not ranked (v2.1.47's rule, task #26966)
// message times: the first of `order` is the newest
const world = (order, n = TEAMS.length) => TEAMS.slice(0, n).map(t => S(t + '-1', t, new Date(Date.UTC(2026, 10, 11, 12, 0, 0) - order.indexOf(t) * 3600e3).toISOString()));

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const NAMES = `[...document.querySelectorAll('#live-sessions-list .desktop-team-row .desktop-team-head strong')].map(e => e.textContent.trim())`;
    const YS = `Object.fromEntries([...document.querySelectorAll('#live-sessions-list .desktop-team-row')].map(r => [r.querySelector('.desktop-team-head strong').textContent.trim(), Math.round(r.getBoundingClientRect().top)]))`;
    const draw4 = order => ev(`window._coralSetLiveSessions(${JSON.stringify(world(order, 4))}); true`);
    const draw = order => ev(`window._coralSetLiveSessions(${JSON.stringify(world(order))}); true`);
    const mouse = (x, y) => client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { for (const k of ['coral-teams-show-all', 'coral-group-by-team', 'coral_collapsed_groups']) localStorage.removeItem(k); window.switchNavTab('agents'); return true; })()`);
        await mouse(1400, 800); // the pointer is off the list
        await draw(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
        await waitFor(`(${NAMES}).length === 5`, 'the five team cards', 10000);
        await waitFor(`(${NAMES}).join() === 'alpha,beta,gamma,delta,epsilon'`, 'the newest message first', 5000);
        // a different team becomes the newest while nobody is pointing at the list: the sort applies
        await draw(['gamma', 'alpha', 'beta', 'delta', 'epsilon']);
        await waitFor(`(${NAMES}).join() === 'gamma,alpha,beta,delta,epsilon'`, 'the sort applies with the pointer away', 5000);
        // the pointer goes over the list: the order is held, whatever arrives
        const y = await ev(`(() => { const r = document.querySelector('#live-sessions-list .desktop-team-row .desktop-team-line1').getBoundingClientRect(); return [Math.round(r.left + 40), Math.round(r.top + r.height / 2)]; })()`);
        await mouse(y[0], y[1]);
        await waitFor(`document.getElementById('live-sessions-list').matches(':hover')`, 'the list is hovered', 3000);
        const before = await ev(YS), order = await ev(`(${NAMES}).join()`);
        await draw(['delta', 'beta', 'alpha', 'gamma', 'epsilon']);
        await draw(['beta', 'delta', 'gamma', 'alpha', 'epsilon']);
        assert.equal(await ev(`(${NAMES}).join()`), order, 'the teams keep their order while the pointer is over the list');
        assert.deepEqual(await ev(YS), before, 'every team keeps its y while hovered');
        // the pointer leaves: what was held is applied
        await mouse(1400, 800);
        await waitFor(`(${NAMES}).join() === 'beta,delta,gamma,alpha,epsilon'`, 'the sort applies after the pointer leaves', 5000);
        // the open team keeps its place when the sort changes with the pointer away
        await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(m => { m.state.selectedTeam = 'gamma'; return true; })`);
        await draw(['beta', 'delta', 'gamma', 'alpha', 'epsilon']);
        const at = await ev(`(${NAMES}).indexOf('gamma')`);
        await draw(['alpha', 'gamma', 'delta', 'beta', 'epsilon']);
        assert.equal(await ev(`(${NAMES}).indexOf('gamma')`), at, 'the open team stays where it was drawn: ' + await ev(`(${NAMES}).join()`));
        await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(m => { m.state.selectedTeam = ''; return true; })`);
        // a touch screen: :hover sticks after a tap, and the order is not held for it (task #26966); focus and menus still hold
        await ev(`(() => { for (const k of ['coral-teams-show-all', 'coral-group-by-team']) localStorage.removeItem(k); return true; })()`);
        await mouse(1400, 800);
        await draw(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
        await waitFor(`(${NAMES}).join() === 'alpha,beta,gamma,delta,epsilon'`, 'the order before the tap', 5000);
        const tp = await ev(`(() => { const r = document.querySelector('#live-sessions-list .desktop-team-row .desktop-team-head strong').getBoundingClientRect(); return [Math.round(r.left + 5), Math.round(r.top + r.height / 2)]; })()`);
        await mouse(tp[0], tp[1]); // the last mouse position stays :hover, as it does after a tap on a touch screen
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row').dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })); true`);
        await draw(['delta', 'gamma', 'beta', 'alpha', 'epsilon']);
        await waitFor(`(${NAMES}).join() === 'delta,gamma,beta,alpha,epsilon'`, 'after a tap the sort applies though :hover may stick', 5000);
        // four teams or fewer are listed in the order given, whatever messages arrive (v2.1.47's rule, task #26966)
        await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(m => { m.state.selectedTeam = ''; return true; })`);
        await mouse(1400, 800);
        await draw4(['alpha', 'beta', 'gamma', 'delta']);
        await waitFor(`(${NAMES}).join() === 'alpha,beta,gamma,delta'`, 'four teams in the order given', 5000);
        await draw4(['delta', 'gamma', 'beta', 'alpha']);
        await draw4(['gamma', 'delta', 'alpha', 'beta']);
        assert.equal(await ev(`(${NAMES}).join()`), 'alpha,beta,gamma,delta', 'four teams are not re-sorted by newest message: ' + await ev(`(${NAMES}).join()`));
        await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(m => { m.state.selectedTeam = ''; return true; })`);
        console.log('PASS agent list: the team order is held under the pointer and applied when it leaves; the open team keeps its place');
    } finally { await client.close(); }
})().catch(e => { console.log(e && e.message || e); process.exit(1); });
