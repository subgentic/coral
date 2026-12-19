// The desktop Teams view for the fold and selection suites of task #27870 (Gemini Beta Tester's v2.1.53 re-walk, R1 and R2): alpha-team (Orchestrator, Alpha Dev) and docs-team, which has
// no Orchestrator (Tech Writer, Doc Two), both folded, nothing selected. The harness's stand-in agents; no server agent runs.
const { framesJs } = require('./wait');
const BASE = require('../test_base').BASE;
async function foldTeams({ Page, Emulation, ev, waitFor, PRELOAD, install }, theme = 'dark') {
    await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
    await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
    await ev(`(() => { localStorage.clear(); localStorage.setItem('coral-desktop-agent-view', 'teams'); return true; })()`);
    await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
    await ev(`(() => { document.documentElement.dataset.theme = '${theme}'; window.__m.agents = {};
        const add = (name, team, orch) => window.__m.add(name, name[0], 3, { board_project: team, display_name: name, board_is_orchestrator: orch, sleeping: false });
        add('Orchestrator', 'alpha-team', true); add('Alpha Dev', 'alpha-team', false); add('Tech Writer', 'docs-team', false); add('Doc Two', 'docs-team', false);
        T.state.liveSessions = Object.values(window.__m.agents).map(a => window.__m.entry(a)); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
    await ev(`(() => { document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`); // the harness's Agents section starts folded
    await waitFor(`document.querySelectorAll('.desktop-team-row').length === 2`, 'two team rows', 8000);
    await ev(framesJs(3));
}
const team = t => `document.querySelector('.desktop-team-row [data-on-click="desktop-team-open"][data-team="${t}"]').closest('.desktop-team-row')`;
const isOpenJs = t => `${team(t)}.classList.contains('is-open')`;
const selectedJs = `(T.state.currentSession && (T.state.currentSession.display_name || T.state.currentSession.name)) || ''`;
const redrawJs = `(() => { T.render.renderLiveSessions(T.state.liveSessions.map(s => ({ ...s }))); return true; })()`; // a live update: the list draws again
module.exports = { foldTeams, team, isOpenJs, selectedJs, redrawJs };
