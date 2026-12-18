// The desktop Teams view with two open teams for the keyboard suites of task #27813 (beta H1-H3): alpha-team (Orchestrator, Alpha Dev on a task, one asleep) and beta-team
// (Beta Lead, Beta Dev on a task, two asleep), the Task box on so each team shows On a task / No task. The harness's stand-in agents; no server agent runs.
const { framesJs } = require('./wait');
const BASE = require('../test_base').BASE;
const CODES = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38 };
async function openTeams({ client, Page, Emulation, ev, waitFor, PRELOAD, install }, width = 1280, view = 'teams') { // view 'agents': the same agents in the Agents view, for a check that a Teams-only change stays there
    await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
    await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: false });
    await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
    await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', '${view}'); localStorage.setItem('coral-group-task', 'true'); return true; })()`);
    await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
    await ev(`(() => { window.__m.agents = {};
        const add = (name, team, orch, sleeping) => window.__m.add(name, name[0], 3, { board_project: team, display_name: name, board_is_orchestrator: orch, sleeping });
        add('Orchestrator', 'alpha-team', true, false); add('Alpha Dev', 'alpha-team', false, false); add('Alpha Sleeper', 'alpha-team', false, true);
        add('Beta Lead', 'beta-team', true, false); add('Beta Dev', 'beta-team', false, false); add('Beta Sleeper', 'beta-team', false, true); add('Beta Sleeper Two', 'beta-team', false, true);
        T.state.liveSessions = Object.values(window.__m.agents).map((a, i) => ({ ...window.__m.entry(a), model: 'claude-opus-5-5', ...(/^(Alpha|Beta) Dev$/.test(a.name) ? { board_task: { id: i + 1, title: 'Fix thing ' + i, status: 'in_progress' } } : {}) }));
        T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
    await ev(`(() => { document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`); // the harness's Agents section starts folded
    if (view !== 'teams') { await waitFor(`document.querySelectorAll('#live-sessions-list .status-head-toggle').length >= 2`, 'the Agents view headings at ' + width, 8000); await ev(framesJs(3)); return; }
    await waitFor(`document.querySelectorAll('.desktop-team-row').length === 2`, 'two team rows at ' + width, 8000);
    for (const t of ['alpha-team', 'beta-team']) {
        await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-open"][data-team="${t}"]').closest('.desktop-team-row').querySelector('[data-on-click="desktop-team-fold"]').click(), true`); // the chevron opens a team (#27857: the name only opens its Orchestrator)
        await waitFor(`!!document.querySelector('.desktop-team-row [data-team="${t}"]')?.closest('.desktop-team-row')?.querySelector('.session-group-item[data-session-id]')`, t + ' open at ' + width, 4000);
    }
    // let the redraws that follow the opening finish (a list quiet for 300 ms): one landing mid-walk restores the focus and restarts a Tab walk (stress, cpu-throttle 4)
    await ev(`new Promise(res => { const l = document.getElementById('live-sessions-list'); let t; const o = new MutationObserver(() => { clearTimeout(t); t = setTimeout(done, 300); }); const done = () => { o.disconnect(); res(true); }; o.observe(l, { subtree: true, childList: true, attributes: true }); t = setTimeout(done, 300); setTimeout(done, 5000); })`);
    await ev(framesJs(3));
}
const keys = client => async (k, shift = false) => { const o = { key: k, code: k, windowsVirtualKeyCode: CODES[k], modifiers: shift ? 8 : 0 }; await client.Input.dispatchKeyEvent({ type: 'keyDown', ...o, ...(k === 'Enter' ? { text: '\r' } : {}) }); await client.Input.dispatchKeyEvent({ type: 'keyUp', ...o }); };
const clicks = (client, ev) => async sel => { const b = await ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`); for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: b[0], y: b[1], button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }); };
module.exports = { openTeams, keys, clicks };
