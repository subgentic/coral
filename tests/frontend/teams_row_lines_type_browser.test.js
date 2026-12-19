// The desktop Teams list draws every agent row one way (#27886, the Operator's preview): a team member and a Projects agent honour Show summary and Show model alike (the model line was
// hidden under a team), and share one type style per level: the heading (team, folder), the agent name, the second line. At 1280, the numbers read from the real page.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');
const { coralReady } = require('./helpers/wait');

const uid = n => '0000' + String(n).padStart(4, '0') + '-0000-4000-8000-000000000000';
const base = { agent_type: 'claude', server: 'local', status: 'idle', model: 'claude-opus-5-5', branch: 'main', staleness_seconds: 100 };
const SESSIONS = [
    { ...base, name: 'orch', session_id: uid(1), display_name: 'Orchestrator', working_directory: '/repo/team-a', board_project: 'team-a', summary: 'Plan the release', board_is_orchestrator: true },
    { ...base, name: 'wrk', session_id: uid(2), display_name: 'Worker', working_directory: '/repo/team-a', board_project: 'team-a', summary: 'Fix the bug' },
    { ...base, name: 'solo', session_id: uid(3), display_name: 'Agent 1', working_directory: '/repo/solo', summary: 'Write the docs' },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const ok = (cond, what) => { if (!cond) failures.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => { const st = window.__coralStatic || '/static/'; const ws = await import(st + 'websocket.js'); const render = await import(st + 'render.js'); const { state } = await import(st + 'state.js');
            if (state.coralWs) { state.coralWs.onclose = null; state.coralWs.onmessage = null; try { state.coralWs.close(); } catch {} }
            localStorage.clear(); state.hub = false; window.__T = { ws, render, state };
            ws.handleCoralMessage({ type: 'coral_update', servers: [], sessions: ${JSON.stringify(SESSIONS)} }); render.flushLiveSessionsRender(); render.renderLiveSessions(state.liveSessions); return true; })()`);
        await openDesktopTeams(ev);
        await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item').length >= 3`, 'the three agents', 8000);
        const redraw = async (choices) => { await ev(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(choices)})) localStorage.setItem('coral-show-' + k, v); window.__T.render.renderLiveSessions(window.__T.state.liveSessions); return true; })()`); await openDesktopTeams(ev); };
        const rowOf = name => `[...document.querySelectorAll('#live-sessions-list li.session-group-item')].find(r => r.getClientRects().length && r.querySelector('.session-label-name')?.textContent.trim() === ${JSON.stringify(name)})`;
        const seen = (name, sel) => ev(`(() => { const r = ${rowOf(name)}; const e = r && r.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && e.textContent.trim().length > 0; })()`);
        const WHO = ['Worker', 'Agent 1']; // a team member and a Projects agent
        // 1. the three Display options on both kinds of row
        await redraw({ model: 'true', summary: 'false' });
        for (const n of WHO) { ok(await seen(n, '.session-model'), n + ': Show model on shows the model line'); ok(!(await seen(n, '.session-line2')), n + ': Show summary off shows no summary line'); }
        await redraw({ model: 'false', summary: 'true' });
        for (const n of WHO) { ok(!(await seen(n, '.session-model')), n + ': Show model off hides the model line'); ok(await seen(n, '.session-line2'), n + ': Show summary on shows the summary line'); }
        await redraw({ model: 'true', summary: 'true' });
        // 2. one type style per level
        const look = (expr) => ev(`(() => { const e = ${expr}; if (!e) return null; const c = getComputedStyle(e); return { size: c.fontSize, weight: c.fontWeight, family: c.fontFamily }; })()`);
        const name = n => look(`${rowOf(n)}?.querySelector('.session-label-name')`), second = n => look(`${rowOf(n)}?.querySelector('.session-model')`), sum = n => look(`${rowOf(n)}?.querySelector('.session-line2')`);
        const same = (a, b, what) => ok(a && b && a.size === b.size && a.weight === b.weight && a.family === b.family, what + ': ' + JSON.stringify([a, b]));
        same(await name('Worker'), await name('Agent 1'), 'a team member and a Projects agent are named in one style');
        same(await second('Worker'), await second('Agent 1'), 'their model lines share one style');
        same(await sum('Worker'), await sum('Agent 1'), 'their summary lines share one style');
        const team = await look(`[...document.querySelectorAll('#live-sessions-list .desktop-team-toggle strong')].find(e => e.getClientRects().length)`);
        const folder = await look(`[...document.querySelectorAll('#live-sessions-list .session-group-header .group-name-text')].find(e => e.getClientRects().length)`);
        same(team, folder, 'the team heading and the folder heading');
        // 3. the same indent and mark place
        const geo = n => ev(`(() => { const r = ${rowOf(n)}; const b = r.getBoundingClientRect(), d = r.querySelector('.session-dot').getBoundingClientRect(), l = r.querySelector('.session-label-name').getBoundingClientRect(), m = r.querySelector('.session-status-line').getBoundingClientRect(); return { dot: Math.round(d.left - b.left), name: Math.round(l.left - b.left), status: Math.round(m.left - b.left), row: Math.round(b.left) }; })()`);
        const gt = await geo('Worker'), gs = await geo('Agent 1');
        ok(gt.dot === gs.dot && gt.name === gs.name && gt.status === gs.status, 'the mark and the name start at the same place: ' + JSON.stringify([gt, gs]));
        assert.deepEqual(failures, [], failures.join('\n'));
        console.log('PASS');
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e.message || e); process.exit(1); });
