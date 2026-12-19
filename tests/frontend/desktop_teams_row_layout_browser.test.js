// Task #26436 (the Operator on the 2.1.46-rc1 DMG, 07:50Z): with the Teams view, an open team's members were drawn in a narrow column beside its header line (the list's `.session-list li`,
// display: flex, out-ranked `.desktop-team-row`), cut to about six letters; asleep members looked awake and "7/71 working · 64 ready" read as everyone woken. Now, at 1280 and with a narrow
// (310 px) sidebar: an open team lists its members under its line, full width, with the Agents view's own rows and grouping (the asleep folded, the archived left out); the team row is its
// name and count, the Orchestrator's activity and model, and "1 working · 6 ready · 4 asleep", with no time; Open team page is the team menu's first item (task #26605; it was an icon button left of the chevron, not
// the row's click); the Teams heading is "Teams · N" alone. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const shotName = (w, side, view) => `${view}-${w}-${side || 'default'}`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, side] of [[1280, null], [1280, 310], [1024, 310]]) {
            const at = `${width} px, sidebar ${side || 'default'}: `;
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); localStorage.removeItem('coral-status-folded'); ${side ? `localStorage.setItem('coral-sidebar-width', '${side}');` : `localStorage.removeItem('coral-sidebar-width');`} return true; })()`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { window.__m.agents = {};
                const names = ['Orchestrator', 'Backend Dev', 'DevOps', 'Frontend Dev', 'Security', 'UI Accessibility', 'Docs Writer', 'Waiting One', 'Lead Developer', 'QA Engineer', 'UI UX', 'Beta Tester', 'Old Worker'];
                const asleep = ['Lead Developer', 'QA Engineer', 'UI UX', 'Beta Tester'];
                for (const [i, name] of names.entries()) window.__m.add(name, name[0], 3, { board_project: 'coral-go-team', display_name: name, board_is_orchestrator: i === 0, sleeping: false });
                T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-opus-5-5', working: a.name === 'Backend Dev', waiting_for_input: a.name === 'Waiting One', sleeping: asleep.includes(a.name), archived: a.name === 'Old Worker', board_task: ['Backend Dev', 'DevOps', 'Frontend Dev'].includes(a.name) ? { id: 1, title: 'Work' } : null }));
                T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await ev(`(() => { document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`); // the harness's Agents section starts folded (no agents at load): open it, so the rows have a size
            await waitFor(`document.querySelectorAll('.desktop-team-row').length === 1 && document.querySelector('.desktop-team-row').getBoundingClientRect().width > 150`, at + 'one team row, on screen', 8000);
            await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]').click(), true`);
            await waitFor(`!!document.querySelector('.desktop-team-row .desktop-team-agents .session-group-item')`, at + 'the team opens with the Agents view rows', 4000);
            // Its Needs you group comes with the Needs you count (task #27984) and the rows move when it lands: wait for what it loads (the person's questions settled, the count's
            // modules), then for the group, so a slow load is waited for, not raced against a timeout.
            await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>new Promise(done=>{const off=m.onOperatorAsksChanged(()=>{if(m.operatorAsksSettled()){off();done(true);}});m.refreshOperatorAsks();if(m.operatorAsksSettled()){off();done(true);}}))`);
            await ev(`Promise.all(['inbox_sidebar.js','team_needs.js'].map(f=>import((window.__coralStatic||'/static/')+f))).then(()=>true)`);
            await waitFor(`!!document.querySelector('.desktop-team-agents .desktop-team-needs-head')`, at + 'the team\'s Needs you group, once its count has loaded');
            await ev(framesJs(4));

            // the members under the line, full width
            const p = await ev(`(() => { const r = e => e.getBoundingClientRect(), row = document.querySelector('.desktop-team-row'), line = row.querySelector('.desktop-team-line'), body = row.querySelector('.desktop-team-agents');
                const rows = [...body.querySelectorAll('.session-group-item')].filter(e => e.getClientRects().length);
                return { row: [Math.round(r(row).left), Math.round(r(row).width)], line: [Math.round(r(line).left), Math.round(r(line).bottom), Math.round(r(line).width)], body: [Math.round(r(body).left), Math.round(r(body).top), Math.round(r(body).width)],
                    n: rows.length, narrowest: Math.min(...rows.map(e => Math.round(r(e).width))), display: getComputedStyle(row).display }; })()`);
            assert.ok(p.row[1] > 150 && p.body[2] > 0 && p.n >= 3, at + 'the boxes are on screen ' + JSON.stringify(p));
            assert.equal(p.display, 'block', at + 'the team row is a block, not a flex row ' + JSON.stringify(p));
            assert.ok(p.body[1] >= p.line[1] - 1, at + 'the members are under the header line, not beside it ' + JSON.stringify(p));
            assert.ok(p.body[2] >= p.row[1] * 0.85 && p.narrowest >= p.row[1] * 0.8, at + 'and about as wide as the row ' + JSON.stringify(p));

            // the Agents view's grouping: the asleep folded, the archived never a row, the groups count the awake
            const g = await ev(`(() => { const body = document.querySelector('.desktop-team-agents'); return {
                subs: [...body.querySelectorAll('.status-sub')].map(s => [s.querySelector('.status-name').textContent.trim(), Number(s.querySelector('.session-group-count').textContent)]),
                fold: [...body.querySelectorAll('[data-on-click=group-sleeping-expand]')].map(f => f.textContent.replace(/\\s+/g, ' ').trim()),
                rows: [...body.querySelectorAll('.session-group-item')].map(e => e.dataset.sessionId) }; })()`);
            assert.ok(g.fold.some(f => /^Sleeping 4$/.test(f)), at + 'the four asleep are the sleeping line ' + JSON.stringify(g));
            const ids = await ev(`Object.fromEntries(T.state.liveSessions.map(s => [s.display_name, s.session_id]))`);
            assert.ok(!g.rows.some(id => ['Lead Developer', 'QA Engineer', 'UI UX', 'Beta Tester', 'Old Worker'].map(n => ids[n]).includes(id)), at + 'no asleep or archived row while folded ' + JSON.stringify(g));
            // task #27984: Waiting One is the Needs you group, right under the Orchestrator, and is not listed again under No task
            const nyou = g.subs.find(x => x[0] === 'Needs you');
            assert.ok(nyou && nyou[1] === 1 && g.rows[0] === ids['Orchestrator'] && g.rows[1] === ids['Waiting One'], at + 'Needs you is Waiting One alone, under the Orchestrator ' + JSON.stringify(g));
            assert.deepEqual(g.subs.find(x => x[0] === 'No task'), ['No task', 3], at + 'No task counts the awake not in Needs you ' + JSON.stringify(g));
            // #27886: the old Agents preference keeps the open Teams roster and awake count.
            await ev(`localStorage.setItem('coral-desktop-agent-view', 'agents'); T.render.renderLiveSessions(T.state.liveSessions); true`);
            await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item') && !!document.querySelector('.desktop-team-agents .desktop-team-needs-head')`, at + 'saved Agents preference keeps the open roster', 4000); // and its Needs you group, which comes with the Needs you count (task #27984): the rows move when it lands
            assert.equal(await ev(`document.querySelector('.desktop-team-count').textContent.trim()`), '8', at + 'the team counts its eight awake agents');
            assert.deepEqual(await ev(`[...document.querySelectorAll('.desktop-team-agents .session-group-item')].map(e => e.dataset.sessionId)`), g.rows, at + 'saved preference keeps the same rows and order');
            assert.deepEqual([...g.rows].sort(), ['Orchestrator', 'Backend Dev', 'DevOps', 'Frontend Dev', 'Security', 'UI Accessibility', 'Docs Writer', 'Waiting One'].map(n => ids[n]).sort(), at + 'every awake member is present');
            await shot(shotName(width, side, 'teams-view'));

            // the team row (task #27667, Calm Tree A1): no time, no summary or model line, only the signal line; line 1 is the name (it opens and closes the agents), the Open team page icon, the menu and the chevron
            const line = await ev(`(() => { const l = document.querySelector('.desktop-team-row .desktop-team-line'); return { smalls: [...l.querySelectorAll('small')].map(x => x.textContent), times: l.querySelectorAll('time').length, order: [...l.querySelectorAll('.desktop-team-line1 button')].filter(b => !b.closest('.sidebar-kebab-menu')).map(c => c.dataset.onClick) }; })()`);
            assert.equal(line.times, 0, at + 'the team row has no time ' + JSON.stringify(line));
            assert.equal(line.smalls.length, 1, at + 'the header has the signal line only: no summary, no model ' + JSON.stringify(line));
            assert.match(line.smalls[0], /^(1 needs you · )?\d+ on a task$/, at + 'the signal line says what needs you and what is working, not "ready" or "asleep" counts (Waiting One becomes "1 needs you" once the Needs you count arrives) ' + JSON.stringify(line));
            assert.deepEqual(line.order, ['desktop-team-open', 'desktop-team-page', 'kebab-toggle', 'desktop-team-fold'], at + 'line 1: the name, the Open team page icon, the menu, the chevron ' + JSON.stringify(line));
            const item = await ev(`(() => { const b = document.querySelector('.desktop-team-row .sidebar-kebab-menu [data-on-click="desktop-team-page"]'); return b ? { text: b.textContent.replace(/\\s+/g, ' ').trim(), first: b === b.parentElement.firstElementChild } : null; })()`);
            assert.ok(item && /Open team page$/.test(item.text) && item.first, at + 'Open team page is the team menu\'s first item ' + JSON.stringify(item));

            const head = await ev(`[...document.querySelectorAll('.desktop-teams-section')][0].textContent.replace(/\\s+/g, ' ').trim()`);
            assert.equal(head, 'Teams · 1', at + 'the heading is "Teams · N" alone');
            assert.equal(await ev(`document.body.textContent.includes('Click to open Orchestrator')`), false, at + 'no "Click to open Orchestrator" hint');

            // Open team page (the menu's first item) opens the Team page and not the Orchestrator; the row still opens the Orchestrator
            await ev(`document.querySelector('.desktop-team-row .sidebar-kebab-btn').click(), true`);
            await ev(`document.querySelector('.desktop-team-row .sidebar-kebab-menu [data-on-click="desktop-team-page"]').click(), true`);
            await waitFor(`!!document.querySelector('#team-page-view')?.getClientRects().length && T.state.selectedTeam === 'coral-go-team'`, at + 'Open team page opens the Team page', 6000);
            assert.equal(await ev(`!!document.querySelector('#live-session-view')?.getClientRects().length`), false, at + 'and not the Orchestrator');
            await ev(`(() => { const r = document.querySelector('.desktop-team-row'); if (!r.querySelector('.desktop-team-agents')) r.querySelector('[data-on-click="desktop-team-open"]').click(); return true; })()`);
            await waitFor(`!!document.querySelector('.desktop-team-row .desktop-team-agents .session-group-item')`, at + 'the name opens the roster', 4000);
            await ev(`[...document.querySelectorAll('.desktop-team-row .desktop-team-agents .session-group-item')].find(li => /Orchestrator/.test(li.textContent)).click(), true`);
            await waitFor(`!!document.querySelector('#live-session-view')?.getClientRects().length && document.querySelector('#terminal-header-identity')?.textContent.includes('Orchestrator')`, at + 'the Orchestrator row still opens its chat', 6000);
        }
        console.log('desktop_teams_row_layout_browser: ok');
    } finally { try { client.close(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
