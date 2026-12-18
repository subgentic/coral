// Task #27802 (Gemini Beta Tester, WCAG AA): the text on a hovered team header, a hovered agent row and the selected agent is 4.5:1 or better against its fill, in the dark and the light theme. Task #27871 (re-walk R3): also N on a task at rest, a hovered row's #N and the count on a header whose menu is open. Isolated dev server, the harness's stand-in agents.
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
            for (let [what, sel] of [['rest', null], ['a hovered agent row', '.desktop-team-agents .session-group-item:not(.active)'], ['the hovered agent row with a task (its #N)', '.desktop-team-agents .session-group-item:has(.task-id-link) .session-label'], ['the hovered #N itself', '.desktop-team-agents .task-id-link'], ['the hovered team header', '.desktop-team-line'], ['the team header with its menu open', 'menu'], ['the selected agent under the pointer', '.desktop-team-agents .session-group-item.active']]) {
                const menu = sel === 'menu'; if (menu) sel = null; // the ⋯ menu open with the pointer away: the header keeps its hover fill through :focus-within (re-walk R3, the count)
                if (sel) await at(sel); else { await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 }); await ev(framesJs(3)); }
                if (menu) {
                    await ev(`document.querySelector('.desktop-team-row .group-kebab-btn').click(); true`);
                    await waitFor(`!!document.querySelector('.sidebar-kebab-menu[style*="display: block"]') && document.querySelector('.desktop-team-line').matches(':focus-within')`, `${theme}: the team menu open, its header focused`, 4000);
                    await ev(framesJs(3));
                }
                // the pieces the re-walk measured under 4.5:1 (R3) are drawn here, so the audit reads them
                assert.deepEqual(await ev(`['.desktop-team-count', '.desktop-team-pulse .pt-working-count', '.desktop-team-agents .task-id-link'].filter(s => !document.querySelector('#live-sessions-list ' + s))`), [], `${theme}, ${what}: the count, N on a task and the #N are drawn`);
                const r = await auditRegion(ev, ['#live-sessions-list']);
                const bad = r.fails.filter(f => f.what === 'text'); // every text fail (it was f => !f.what, which no text fail matches: the suite read nothing)
                assert.deepEqual(bad, [], `${theme}, ${what}: every text in the Teams list is 4.5:1 or better ` + JSON.stringify(bad.slice(0, 4)));
                assert.ok(r.checked > 5, 'the audit read the list');
                if (menu) { await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`); await waitFor(`!document.querySelector('.sidebar-kebab-menu[style*="display: block"]')`, `${theme}: the team menu closed`, 4000); await ev(`document.activeElement?.blur(); true`); await ev(framesJs(2)); }
            }
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
