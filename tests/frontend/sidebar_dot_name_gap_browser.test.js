// task #22747 (Operator, from a shot: "The text is going over the agent name"): in the sidebar list the status dot sits in its own space before the name, with a gap, in every group
// (Team, On a task / No task, Status) and at every sidebar width down to the narrowest; the name is what truncates. 1280 and 390, 200% text. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const cases = [[1280, 800, false, '#live-sessions-list', 'coral-sidebar-width', '200'], [1280, 800, false, '#live-sessions-list', 'coral-sidebar-width', '240'], [1280, 800, false, '#live-sessions-list', 'coral-sidebar-width', '320'], [390, 844, true, '#mobile-session-list', 'x', '0']];
        for (const [w, h, mobile, list, wkey, wval] of cases) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('${wkey}', '${wval}'); true`);
            for (const zoom of [1, 2]) for (const [team, task] of [[true, true], [true, false], [false, false]]) {
                await ev(`(() => { document.documentElement.style.fontSize = '${zoom * 16}px'; localStorage.setItem('coral-group-team', '${team}'); localStorage.setItem('coral-group-task', '${task}'); const m = window.__m; for (const id of Object.keys(m.agents)) delete m.agents[id];
                    m.add('Frontend Dev Teams UI', 'F', 2, { sleeping: false, board_project: 'gap-team', board_is_orchestrator: false });
                    m.add('QA Reviewer 2', 'Q', 2, { sleeping: false, board_project: 'gap-team', board_is_orchestrator: false });
                    m.add('DevOps Engineer', 'D', 2, { sleeping: true, sleep_reason: 'agent_exited', board_project: 'gap-team', board_is_orchestrator: false });
                    const base = m.entry.__base || m.entry; T.state.liveSessions = Object.values(m.agents).map(a => { const e = m.entry(a); return a.name === 'QA Reviewer 2' ? { ...e, board_task: { id: 22680, title: 'Store ra', status: 'in_progress' } } : e; }); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
                if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
                else await waitFor(`!!document.querySelector('${list} .desktop-team-fold')`, `${w}/${wval}: the team row`, 6000), await ev(`document.querySelector('${list} .desktop-team-fold[aria-expanded=false]')?.click(); true`); // #27886: the desktop list is Teams; open the team to see its agents
                await waitFor(`document.querySelectorAll('${list} .session-group-item .session-dot').length >= 2`, `${w}/${wval}: the rows`, 6000);
                await ev(framesJs(4));
                if (process.env.CORAL_SCREENSHOT_DIR && zoom === 1 && team && task) require('node:fs').writeFileSync(require('node:path').join(process.env.CORAL_SCREENSHOT_DIR, `sidebar_${process.env.CORAL_SHOT_TAG || 'after'}_${w}_${wval}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
                const bad = await ev(`[...document.querySelectorAll('${list} .session-group-item')].filter(r => r.getClientRects().length).flatMap(r => { const d = r.querySelector('.session-dot'), n = r.querySelector('.session-label-name, .session-label'); if (!d || !n) return []; const a = d.getBoundingClientRect(), b = n.getBoundingClientRect(); return a.right + 2 > b.left ? [{ row: r.dataset.sessionId, dotRight: Math.round(a.right), nameLeft: Math.round(b.left) }] : []; })`);
                assert.deepEqual(bad, [], `${w}/${wval} zoom ${zoom} team ${team} task ${task}: the dot has its own space before the name ` + JSON.stringify(bad));
            }
        }
        await ev(`document.documentElement.style.fontSize = ''; localStorage.removeItem('coral-sidebar-width'); true`);
        console.log('PASS the status dot never covers the agent name');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
