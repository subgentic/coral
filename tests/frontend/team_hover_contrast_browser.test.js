// Task #27802 (Gemini Beta Tester, WCAG AA): the text on a hovered team header, a hovered agent row and the selected agent is 4.5:1 or better against its fill, in the dark and the light theme. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs, coralReady } = require('./helpers/wait');
const { setTheme, auditRegion } = require('./helpers/contrast');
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
            ['Orchestrator', 'Backend Dev', 'Reviewer', 'Sleepy'].forEach((n, i) => window.__m.add('a' + i, n[0], 3, { sleeping: n === 'Sleepy', display_name: n, board_project: 'atlas-team', board_is_orchestrator: i === 0 }));
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-sonnet-5-5', working: a.display_name === 'Backend Dev', summary: 'x', board_task: a.display_name === 'Backend Dev' ? { id: 17, title: 'Build it' } : null }));
            T.state.currentSession = T.state.liveSessions.find(s => s.display_name === 'Reviewer') || T.state.liveSessions[2];
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true;
        })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 1 && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, 'the team row', 6000);
        if (!(await ev(`!!document.querySelector('.desktop-team-agents')`))) await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]').click(); true`);
        await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item')`, 'the open team', 5000);
        await ev(`[...document.querySelectorAll('.desktop-team-agents .session-group-item')].find(li => /Reviewer/.test(li.textContent)).click(); true`); // select an agent with a real click (expanding no longer selects one)
        await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item.active')`, 'a selected agent', 5000);
        await ev(framesJs(4));
        const at = async sel => { const b = await ev(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: b.x, y: b.y }); await ev(framesJs(4)); };
        for (const theme of ['dark', 'light']) {
            await setTheme(ev, theme);
            for (const [what, sel] of [['rest', null], ['a hovered agent row', '.desktop-team-agents .session-group-item:not(.active)'], ['the hovered team header', '.desktop-team-line'], ['the selected agent under the pointer', '.desktop-team-agents .session-group-item.active']]) {
                if (sel) await at(sel); else { await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 }); await ev(framesJs(3)); }
                const r = await auditRegion(ev, ['#live-sessions-list']);
                const bad = r.fails.filter(f => !f.what);
                assert.deepEqual(bad, [], `${theme}, ${what}: every text in the Teams list is 4.5:1 or better ` + JSON.stringify(bad.slice(0, 4)));
                assert.ok(r.checked > 5, 'the audit read the list');
            }
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
