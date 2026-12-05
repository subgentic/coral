// Walk 3 M2 (task #23297): the Agents tab said an agent was "doing" its queued task (#3) while another task (#5) was in progress. The Doing column is the task in progress, whichever order the status lists them. The board's
// /status answer is stubbed with the queued task first, as the walk's server sent it. 1280 px and 390 px, light and dark.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const TEAM = `qa-doing-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const problems = [];
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
        try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const theme of ['light', 'dark']) for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w} px ${theme}: `;
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM);
            await ev(`(() => { const R = window.fetch.bind(window); window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/board/${TEAM}/status') {
                    const a = (name, availability, open, tasks) => ({ name, subscriber_id: name, agent_type: 'claude', availability, available: availability === 'available', reason: availability === 'busy' ? 'Working' : 'Idle', tasks, open_tasks: open, ...(tasks.some(t => t.status === 'in_progress') ? { task_since: new Date(Date.now() - 600000).toISOString() } : {}) });
                    const agents = [a('Backend Dev', 'busy', 2, [{ id: 3, scope: 'board', title: 'Queued review', status: 'pending' }, { id: 5, scope: 'board', title: 'Review in progress', status: 'in_progress' }]), a('Orchestrator', 'available', 0, []), a('Frontend Dev', 'busy', 1, [{ id: 12, scope: 'board', title: 'Style it', status: 'in_progress' }])];
                    return Promise.resolve(new Response(JSON.stringify({ agents, summary: { total: 3, available: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })); }
                return R(u, o); }; return true; })()`);
            await openTeam(ev, waitFor, TEAM); await settle(500);
            await ev(`(() => { const t = window.__tp.tabs().find(x => window.__tp.tabLabel(x) === 'Agents'); t.click(); return true; })()`);
            // Rows 4 (83287c5e78): a row's cells no longer come in page order after its name (status and agent sit between), so read Backend Dev's own row. Was: the four page lines after 'Backend Dev' when the next starts with '#'.
            const near = `(() => { const r = [...document.querySelectorAll('#team-panel-agents .ir-row')].find(x => x.querySelector('.ir-name')?.textContent.trim() === 'Backend Dev'); return r ? r.innerText.split('\\n').map(x => x.trim()).filter(Boolean).join(' | ') : ''; })()`;
            await waitFor(`/#(3|5)\\b/.test(${near})`, `${at}Backend Dev's Doing text`, 8000);
            const row = await ev(near);
            check(/#5\b/.test(row) && !/#3\b/.test(row), `${at}Doing is the task in progress (#5), not the queued #3: ${row}`);
            check(!(await ev(`document.documentElement.scrollWidth > innerWidth + 1`)), `${at}nothing is wider than the screen`);
        }
    } finally { await removeBoards(ev, [TEAM]).catch(() => { }); await client.close(); }
    if (problems.length) { console.error('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('team_agents_doing_browser: ok');
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
