// Task #26402 (the Operator 06:43Z): with Team and Task ticked, a team's asleep members were folded inside its On a task / No task groups, so a team with both groups folded showed no
// "N sleeping agents" line, and an asleep agent opened by a direct jump (search, a link, a notification, the URL: not its row) was nowhere in the sidebar.
// Now: (1) every team shows its asleep members after the split, as the Team view does (rows up to three, then the "N sleeping agents" fold); (2) the agent open in the main pane is always drawn
// and marked current: under a folded On a task / No task group, a folded sleeping line and a folded team. At 1280 the list also brings it into view. 1280 and 390 px; the harness's stand-in agents.
// #27886: at 1280 the list is the Teams list: the team row opens to On a task / No task and one "Sleeping N" heading; a jump to one of its members opens a folded team.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, list] of [[1280, 800, false, '#live-sessions-list'], [390, 844, true, '#mobile-session-list']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); localStorage.removeItem('coral-status-folded'); localStorage.removeItem('coral_collapsed_groups'); localStorage.removeItem('coral-sleeping-expanded:jump-team');
                const m = window.__m; for (const id of Object.keys(m.agents)) delete m.agents[id];
                window.__tasks = {}; const task = id => ({ __task: id }); const base = m.entry.__base || m.entry, answer = a => ({ ...base.call(m, a), board_task: window.__tasks[a.name] || null }); answer.__base = base; m.entry = answer; // the board's task data, as group_by_orchestrator gives it
                const add = m.add.bind(m); m.add = (n, k, l, x) => { if (x.__task) window.__tasks[n] = { id: x.__task, title: 'Task ' + x.__task, status: 'in_progress' }; return add(n, k, l, x); };
                for (let i = 1; i <= 24; i++) m.add('filler-' + i, 'F', 2, { sleeping: false, board_project: 'aaa-filler', board_is_orchestrator: false }); // a long team above: the jumped-to row starts below the fold at 1280
                m.add('jump-orch', 'O', 2, { sleeping: false, board_project: 'jump-team', board_is_orchestrator: true, display_name: 'Orchestrator' });
                for (let i = 1; i <= 4; i++) m.add('busy-' + i, 'B', 2, { sleeping: false, board_project: 'jump-team', board_is_orchestrator: false, ...task(900 + i) });
                for (let i = 1; i <= 2; i++) m.add('free-' + i, 'R', 2, { sleeping: false, board_project: 'jump-team', board_is_orchestrator: false });
                m.add('nap-task', 'N', 2, { sleeping: true, board_project: 'jump-team', board_is_orchestrator: false, ...task(950) });
                for (const n of ['nap-1', 'nap-2', 'nap-3', 'beta-tester-codex']) m.add(n, 'N', 2, { sleeping: true, board_project: 'jump-team', board_is_orchestrator: false });
                T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a)); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            const sync = async () => { await ev(`T.render.renderLiveSessions(T.state.liveSessions), true`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev); if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`); await ev(framesJs(4)); };
            await sync();
            const team = mobile ? `${list} .session-team-group:has(> .board-card-header[data-group-name="jump-team"])` : `${list} .desktop-team-row:has(.desktop-team-toggle[data-team="jump-team"])`;
            if (!mobile) await ev(`(() => { const b = document.querySelector('${team} [data-on-click="desktop-team-fold"][aria-expanded="false"]'); if (b) b.click(); return true; })()`); // open only the jump team: its sleeping heading and groups stay as folded as the checks below set them
            await waitFor(`document.querySelectorAll('${team} .status-sub:not(.sleeping-summary-row)').length === 2`, `${w}: the team splits On a task / No task`, 8000).catch(async e => { throw new Error(e.message + ' ' + await ev(`JSON.stringify({ n: T.state.liveSessions.length, teams: [...document.querySelectorAll('${list} .session-team-group')].map(g => g.textContent.replace(/\\s+/g, ' ').slice(0, 200)), html: (document.querySelector('${list}') || {}).innerHTML?.slice(0, 600) })`)); });
            const view = () => ev(`(() => { const t = document.querySelector('${team}'); const vis = e => !!e && e.getClientRects().length > 0;
                const subs = [...t.querySelectorAll('.status-sub:not(.sleeping-summary-row)')].map(s => [s.querySelector('.status-name').textContent.trim(), Number(s.querySelector('.session-group-count').textContent)]);
                const fold = t.querySelector('.sleeping-summary-row:not(.archived-summary-row)');
                const cur = [...document.querySelectorAll('${list} .session-group-item.list-row-current')];
                return { subs, fold: fold ? fold.textContent.replace(/\\s+/g, ' ').trim() : '', foldIn: !!fold && fold.hasAttribute('data-in'), foldShown: vis(fold),
                    cur: cur.map(c => c.dataset.sessionId), curShown: cur.filter(vis).map(c => c.dataset.sessionId), curAria: cur.map(c => c.getAttribute('aria-current')) }; })()`);

            // (1) the team's asleep members are its own "5 sleeping agents" line, after the split and in neither group; the groups count their awake rows
            let v = await view();
            assert.deepEqual(v.subs, [['On a task', 4], ['No task', 2]], `${w}: the groups hold the awake members ` + JSON.stringify(v));
            assert.match(v.fold, mobile ? /^5 sleeping agents/ : /^Sleeping 5\b/, `${w}: the team has its sleeping line ` + JSON.stringify(v));
            assert.equal(v.foldIn, false, `${w}: the sleeping line is the team's, not inside a group ` + JSON.stringify(v));
            const subToggle = name => ev(`(() => { const s = [...document.querySelectorAll('${team} .status-sub:not(.sleeping-summary-row)')].find(x => x.querySelector('.status-name').textContent.trim() === '${name}'); s.querySelector('button').click(); return true; })()`);
            await subToggle('On a task'); await sync(); await subToggle('No task'); await sync();
            v = await view();
            assert.equal(v.foldShown, true, `${w}: with both groups folded the sleeping line is still there (the Operator's shot had none) ` + JSON.stringify(v));

            // (2) a direct jump to an asleep agent: not its row (the sleeping line is folded, both groups too): its row is drawn, marked current and shown
            const jump = async id => { await ev(`(() => { const s = T.state.liveSessions.find(x => x.session_id === '${id}'); T.state.selectedTeam = null; T.state.atWelcome = false; T.state.currentSession = { type: 'live', name: s.name, agent_type: s.agent_type, session_id: s.session_id, board_project: s.board_project }; return true; })()`); await sync(); };
            await jump('beta-tester-codex-id');
            v = await view();
            assert.deepEqual(v.cur, ['beta-tester-codex-id'], `${w}: the open asleep agent has its row ` + JSON.stringify(v));
            assert.deepEqual(v.curAria, ['true'], `${w}: marked current`);
            assert.deepEqual(v.curShown, ['beta-tester-codex-id'], `${w}: and shown under the folded sleeping line ` + JSON.stringify(v));
            { const keep = await view(); assert.match(keep.fold, mobile ? /^5 sleeping agents/ : /^Sleeping 4\b/, // the Teams list draws the open asleep agent on its own, above the heading, which counts the other four
                `${w}: the line keeps its count ` + JSON.stringify(keep)); }
            if (!mobile) {
                const inBox = await ev(`(() => { const r = document.querySelector('${list} .list-row-current').getBoundingClientRect(); let p = document.querySelector('${list}'); while (p && !(p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement; const b = p ? p.getBoundingClientRect() : { top: 0, bottom: innerHeight }; return { top: Math.round(r.top), bottom: Math.round(r.bottom), boxTop: Math.round(b.top), boxBottom: Math.round(Math.min(b.bottom, innerHeight)) }; })()`);
                assert.ok(inBox.top >= inBox.boxTop - 1 && inBox.bottom <= inBox.boxBottom + 1, `${w}: the list brings the jumped-to row into view ` + JSON.stringify(inBox));
            }

            // an awake agent in the folded On a task group, then an asleep one with a task (it is in the sleeping line, not the group)
            await jump('busy-3-id'); v = await view();
            assert.deepEqual(v.curShown, ['busy-3-id'], `${w}: the open agent shows under its folded group ` + JSON.stringify(v));
            assert.deepEqual(v.subs, [['On a task', 4], ['No task', 2]], `${w}: the counts do not change`);
            await jump('nap-task-id'); v = await view();
            assert.deepEqual(v.curShown, ['nap-task-id'], `${w}: an asleep agent with a task shows too ` + JSON.stringify(v));

            // a folded team: the open agent's row stays, the team's other rows do not
            if (!mobile) { // the Teams list: a jump to a member of a folded team opens the team (search, a notification), so its row is drawn and current
                await ev(`document.querySelector('${team} [data-on-click="desktop-team-fold"]').click(); true`); await sync();
                await jump('nap-1-id'); await ev(`import((window.__coralStatic || '/static/') + 'desktop_teams.js').then(m => { m.syncDesktopTeams(); return true; })`); await ev(framesJs(3)); v = await view(); // the selection reveal runs in the Teams redraw
                assert.deepEqual(v.curShown, ['nap-1-id'], `${w}: a jump into a folded team opens it and shows the row ` + JSON.stringify(v));
                continue;
            }
            await ev(`localStorage.setItem('coral_collapsed_groups', JSON.stringify(['jump-team'])), true`); await jump('beta-tester-codex-id');
            const folded = await ev(`(() => { const t = document.querySelector('${team}'); const rows = [...t.querySelectorAll('.session-group-item')].filter(e => e.getClientRects().length); return rows.map(r => r.dataset.sessionId); })()`);
            assert.deepEqual(folded, ['beta-tester-codex-id'], `${w}: a folded team shows only the open agent's row ` + JSON.stringify(folded));
            await ev(`localStorage.removeItem('coral_collapsed_groups'), true`);
        }
        console.log('sidebar_open_agent_asleep_browser: ok');
    } finally { try { client.close(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
