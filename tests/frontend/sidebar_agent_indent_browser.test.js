// Task #23884 (Operator, from shots: "we are probably giving too much of an indent on our agents"; on the first shots: "give me sligthly more spacing"): in the agent sidebar the status mark sits one small step
// (6 px) in from the team's chevron and the agent's name the same step in from the team's name; the "On a task" / "No task" heads and the sleeping-agents line line up with the names. 1280 (sidebar 290,
// 200 and the default) and a 700 px touch screen (the phone draws cards at 600 px and narrower, task #24652). Drives Chrome over CDP.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { openTeams } = require('./helpers/teams_keyboard_setup');
const BASE = require('./test_base').BASE;
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, list, width] of [[1280, 800, false, '#live-sessions-list', '290'], [1280, 800, false, '#live-sessions-list', '200'], [1280, 800, false, '#live-sessions-list', ''], [700, 900, true, '#mobile-session-list', '']]) { /* touch rows at 700 px: at 600 px and narrower the phone draws cards (task #24652; phone_agents_cards checks them) */
            const at = `${w}/${width || 'default'}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { localStorage.removeItem('coral-sidebar-width'); if (${JSON.stringify(width)}) localStorage.setItem('coral-sidebar-width', ${JSON.stringify(width)}); return true; })()`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); const m = window.__m; for (const id of Object.keys(m.agents)) delete m.agents[id];
                m.add('Orchestrator', 'O', 2, { sleeping: false, board_project: 'indent-team', board_is_orchestrator: true });
                m.add('QA Reviewer', 'Q', 2, { sleeping: false, board_project: 'indent-team', board_is_orchestrator: false });
                m.add('Frontend Dev', 'F', 2, { sleeping: false, board_project: 'indent-team', board_is_orchestrator: false });
                for (const n of ['s-1', 's-2', 's-3', 's-4']) m.add(n, 'G', 2, { sleeping: true, sleep_reason: 'coral_stopped', board_project: 'indent-team', board_is_orchestrator: false });
                T.state.liveSessions = Object.values(m.agents).map(a => { const e = m.entry(a); return a.name === 'QA Reviewer' ? { ...e, board_task: { id: 41, title: 'Store receipts', status: 'in_progress' } } : e; }); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
            else await openDesktopTeams(ev); // #27886: the desktop list is Teams; open the team to see its agents
            await waitFor(`document.querySelectorAll('${list} .session-group-item .session-dot').length >= 2`, `${at}: the rows`, 8000);
            await ev(framesJs(4));
            const g = await ev(`(() => { const L = document.querySelector('${list}'), shown = s => [...L.querySelectorAll(s)].filter(e => e.getClientRects().length), left = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left; }, mid = e => { const r = e.getBoundingClientRect(); return r.left + r.width / 2; };
                const chev = shown(${mobile ? "'.group-chevron'" : "'.desktop-team-glyph'"})[0], team = shown(${mobile ? "'.group-name-text'" : "'.desktop-team-toggle strong'"})[0];
                return { chevron: mid(chev), chevronW: chev.getBoundingClientRect().width, team: left(team), rows: shown('.session-group-item').map(r => { const d = r.querySelector('.session-dot'), n = r.querySelector('.session-label-name, .sln-head'), b = r.getBoundingClientRect(), dr = d.getBoundingClientRect(); return { name: left(n), dot: mid(d), dotL: dr.left - b.left, h: b.height }; }),
                    heads: shown('.status-sub .status-name, .status-head .status-name').map(left), sleeping: shown('.sleeping-summary-row:not(.archived-summary-row) .sleeping-summary-label').map(left), moon: shown('.sleeping-summary-row:not(.archived-summary-row) svg').map(mid) }; })()`);
            if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/indent-${w}-${width || 'default'}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            const STEP = 6, near = (a, b, by = 2) => Math.abs(a - b) <= by, say = ' ' + JSON.stringify(g);
            assert.ok(g.rows.length >= 2, at + ': rows' + say);
            if (!mobile) { // #27886: the Teams list draws the team's glyph, then its name; its agents sit a few px in from the name, their marks under the glyph, the On a task / No task heads from the team's name (caret, then the words)
                for (const r of g.rows) {
                    assert.ok(r.name >= g.team && r.name - g.team <= 8, `${at}: an agent's name starts a small step in from the team's name` + say);
                    assert.ok(near(r.dot, g.chevron, 4), `${at}: the status mark sits under the team's glyph` + say);
                    assert.ok(r.dotL >= 3, `${at}: the mark stays inside the row` + say);
                }
                assert.ok(g.heads.length >= 1 && g.heads.every(x => x >= g.team), `${at}: "On a task" and "No task" start at or after the team's name, their caret at the name (task #27879: the exact offsets are checked below)` + say);
                continue;
            }
            for (const r of g.rows) {
                assert.ok(near(r.name, g.team + STEP), `${at}: an agent's name starts one small step in from the team's name` + say);
                assert.ok(near(r.dot, g.chevron + STEP), `${at}: the status mark sits the same step in from the team's chevron` + say);
                assert.ok(r.dotL >= 3, `${at}: the mark stays inside the row` + say);
                if (mobile) assert.ok(r.h >= 44, `${at}: a phone row is a 44 px target` + say);
            }
            assert.ok(g.heads.length >= 1 && g.heads.every(x => near(x, g.team + STEP)), `${at}: "On a task" and "No task" line up with the names` + say);
            assert.ok(g.sleeping.length >= 1 && g.sleeping.every(x => near(x, g.team + STEP)) && g.moon.every(x => near(x, g.chevron + STEP)), `${at}: the sleeping-agents line's words line up with the names, its moon under the chevron` + say);
        }
        await ev(`localStorage.removeItem('coral-sidebar-width'); true`);
        // The Teams view at 1280 (task #27879, Operator: the heading carets start at the team name, not in the gutter): the agent names stay 3 px in from the team name, a heading's caret
        // starts at the team name and its words after the 8 px caret and 6 px gap; the Agents view above keeps its caretless heads at the names.
        await Emulation.setTouchEmulationEnabled({ enabled: false }); // the 700 px pass above left touch on: these are mouse rows
        await openTeams({ client, Page, Emulation, ev, waitFor, PRELOAD, install });
        await waitFor(`!!document.querySelector('#live-sessions-list .desktop-team-agents .status-head-toggle .status-caret')`, 'teams: an open team with its headings', 8000);
        await ev(framesJs(3));
        const tv = await ev(`[...document.querySelectorAll('#live-sessions-list .desktop-team-row')].filter(r => r.querySelector('.desktop-team-agents')).map(row => { const x = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left; }, team = x(row.querySelector('.desktop-team-head strong'));
            return { team, names: [...row.querySelectorAll('.desktop-team-agents .session-group-item')].filter(e => e.getClientRects().length).map(e => x(e.querySelector('.session-label-name, .sln-head')) - team), carets: [...row.querySelectorAll('.status-head-toggle .status-caret')].map(c => c.getBoundingClientRect().left - team), heads: [...row.querySelectorAll('.status-head-toggle .status-name')].map(n => x(n) - team) }; })`);
        const near = (a, b, by = 1) => Math.abs(a - b) <= by, say = ' ' + JSON.stringify(tv);
        assert.ok(tv.length >= 1 && tv.every(t => t.names.length >= 1 && t.carets.length >= 1), 'teams: open teams with rows and headings' + say);
        for (const t of tv) {
            assert.ok(t.names.every(d => near(d, 3)), 'teams: the agent names stay 3 px in from the team name' + say);
            assert.ok(t.carets.every(d => near(d, 0, 0.5)), 'teams: each heading caret starts at the team name' + say);
            assert.ok(t.heads.every(d => near(d, 14)), 'teams: each heading word starts after the caret and its gap, 14 px in' + say);
        }
        console.log('PASS agent rows are indented one small step past the team name');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
