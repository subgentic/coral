// Task #28044 (Codex beta walk #28039, findings 6 and 7): a Codex Orchestrator in Auto mode stood at a permission footer while its terminal showed work, so its row and chat said
// Working (display_activity_hint.js), but the Teams view's team row counted only s.working and said "Idle"; and an agent with a pending task said "queued" while it worked.
// The team row now counts an agent the way its own row reads it, and a working agent is never "queued" (#27972). Desktop 1440 (the walk's size), Teams view, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'false'); localStorage.setItem('coral-show-task', 'true'); localStorage.removeItem('coral-status-folded'); return true; })()`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        const problems = [];
        // pass 'mixed': the Orchestrator Working by the hint, the Lead by s.working; pass 'hint': both by the hint, as in the walk (the team row said Idle)
        for (const pass of ['mixed', 'hint', 'notask']) { // 'notask': Working agents that hold no board task (task #28169): the row counts them as Working, not Idle
        const draw = `(() => { window.__m.agents = {};
            for (const name of ['Orchestrator', 'Lead']) window.__m.add(name, name[0], 3, { board_project: 'codex-walk', display_name: name, board_is_orchestrator: name === 'Orchestrator', sleeping: false });
            const now = Date.now(), iso = t => new Date(t).toISOString();
            const hint = { working: false, waiting_for_input: true, waiting_kind: 'permission', waiting_since: iso(now - 5000), display_activity_hint: 'working', display_activity_hint_at: iso(now - 200) };
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), agent_type: 'codex', model: 'gpt-5.6-luna',
                ...(${pass === 'notask' ? 'true' : 'false'} ? (a.name === 'Orchestrator' ? hint : { working: true, waiting_for_input: false })
                    : a.name === 'Orchestrator' ? { ...hint, board_task: { id: 1, status: 'pending', title: 'Plan the app' } }
                    : ${pass === 'hint' ? 'true' : 'false'} ? { ...hint, board_task: { id: 2, status: 'pending', title: 'Build the app' } } : { working: true, waiting_for_input: false, board_task: { id: 2, status: 'pending', title: 'Build the app' } }) }));
            T.render.renderLiveSessions(T.state.liveSessions); return true; })()`;
        await ev(draw);
        await ev(`(() => { document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 1`, 'one team row', 8000);
        await ev(draw); // a fresh hint (it lasts 10 s) for the measured draw
        await ev(`(() => { const f = document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]'); if (f && f.getAttribute('aria-expanded') !== 'true') f.click(); return true; })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row .desktop-team-agents .session-group-item').length === 2`, pass + ': the open team lists both agents', 4000);
        await ev(framesJs(2));
        const s = await ev(`(() => { const team = document.querySelector('.desktop-team-row .desktop-team-line') || document.querySelector('.desktop-team-row');
            const rows = [...document.querySelectorAll('.desktop-team-row .desktop-team-agents .session-group-item')].map(r => ({ name: r.querySelector('.session-label')?.textContent.trim(), state: r.dataset.state, queued: [...r.querySelectorAll('.status-queued')].some(q => q.getClientRects().length) }));
            return { team: team.textContent.replace(/\\s+/g, ' ').trim(), rows }; })()`);
        console.log(pass + ' team row: ' + JSON.stringify(s));
        for (const r of s.rows) {
            if (r.state !== 'working') problems.push(`${pass}: ${r.name}'s row reads ${r.state}, the walk saw Working`);
            if (r.queued) problems.push(`${pass}: ${r.name}'s row says queued while it works (finding 7)`);
        }
        const working = s.rows.filter(r => r.state === 'working').length;
        if (/\bIdle\b/.test(s.team)) problems.push(`${pass}: the team row says Idle while ${working} of its rows say Working (finding 6): "${s.team}"`);
        // with a board task the team row's count reads "N on a task" (#27802, #27871); with none it reads "N working", as the rows do (task #28169), one per row that reads Working
        const word = pass === 'notask' ? 'working' : 'on a task';
        if (!new RegExp(`\\b${working} ${word}\\b`).test(s.team)) problems.push(`${pass}: the team row says "${working} ${word}" as its rows do: "${s.team}"`);
        await shot('codex-team-row-working-1440-' + pass);
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS codex_team_row_working: the team row counts the Codex agents its rows show Working; no queued on a working row');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
