// Task #23884 (Operator: "we are probably giving too much of an indent on our agents") moved the status mark under the team's chevron; task #24365 (Operator, through a self-hosted Hub: "We lost all
// of our indentation on the hub for teams") picked the middle step: the mark sits under the first letter of its group's name (a team's or a folder's) and the agent's name starts 14 px further in, so an
// agent always starts right of its group's name. The "On a task" / "No task" heads and the sleeping-agents line line up with the names. 1280 (sidebar 290, 200 and the default) and 390, on the local
// sidebar and in Hub mode (body.cloud-mode: the same sheets). In a sidebar dragged in to its 200 px least the step gives up to 8 px, so a name, its 8ch and the time keep one line (agent_row_name_room).
// Drives Chrome over CDP.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, list, width, hub] of [[1280, 800, false, '#live-sessions-list', '290'], [1280, 800, false, '#live-sessions-list', '200'], [1280, 800, false, '#live-sessions-list', ''], [1280, 800, false, '#live-sessions-list', '', true], [390, 844, true, '#mobile-session-list', ''], [390, 844, true, '#mobile-session-list', '', true]]) {
            const at = `${w}/${width || 'default'}${hub ? '/hub' : ''}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { localStorage.removeItem('coral-sidebar-width'); if (${JSON.stringify(width)}) localStorage.setItem('coral-sidebar-width', ${JSON.stringify(width)}); return true; })()`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); const m = window.__m; for (const id of Object.keys(m.agents)) delete m.agents[id];
                m.add('Orchestrator', 'O', 2, { sleeping: false, board_project: 'indent-team', board_is_orchestrator: true });
                m.add('QA Reviewer', 'Q', 2, { sleeping: false, board_project: 'indent-team', board_is_orchestrator: false });
                m.add('Frontend Dev', 'F', 2, { sleeping: false, board_project: 'indent-team', board_is_orchestrator: false });
                for (const n of ['s-1', 's-2', 's-3', 's-4']) m.add(n, 'G', 2, { sleeping: true, sleep_reason: 'coral_stopped', board_project: 'indent-team', board_is_orchestrator: false });
                m.add('game-jam', 'J', 2, { sleeping: false }); // an agent on its own: a folder group (chevron, folder icon, name)
                if (${!!hub}) document.body.classList.add('cloud-mode'); else document.body.classList.remove('cloud-mode');
                T.state.liveSessions = Object.values(m.agents).map(a => { const e = m.entry(a); return a.name === 'QA Reviewer' ? { ...e, board_task: { id: 41, title: 'Store receipts', status: 'in_progress' } } : e; }); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
            await waitFor(`document.querySelectorAll('${list} .session-group-item .session-dot').length >= 2`, `${at}: the rows`, 8000);
            await ev(framesJs(4));
            const g = await ev(`(() => { const L = document.querySelector('${list}'), shown = s => [...L.querySelectorAll(s)].filter(e => e.getClientRects().length), left = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left; }, mid = e => { const r = e.getBoundingClientRect(); return r.left + r.width / 2; };
                const groupName = r => { const t = r.closest('.board-card-agents'); if (t) return t.closest('.session-team-group').querySelector('.group-name-text'); let h = r.previousElementSibling; while (h && !h.matches('.session-group-header')) h = h.previousElementSibling; return h && h.querySelector('.group-name-text'); };
                const kind = r => r.closest('.board-card-agents') ? 'team' : 'folder';
                return { rows: shown('.session-group-item').map(r => { const d = r.querySelector('.session-dot'), n = r.querySelector('.session-label-name, .sln-head'), b = r.getBoundingClientRect(), dr = d.getBoundingClientRect(), gn = groupName(r); return { kind: kind(r), group: gn ? left(gn) : null, name: left(n), dotL: dr.left, dotIn: dr.left - b.left, h: b.height }; }),
                    team: left(shown('.session-team-group .group-name-text')[0]),
                    heads: shown('.status-sub .status-name, .status-head .status-name').map(left), sleeping: shown('.sleeping-summary-row:not(.archived-summary-row) .sleeping-summary-label').map(left), moon: shown('.sleeping-summary-row:not(.archived-summary-row) svg').map(mid) }; })()`);
            if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/indent-${w}-${width || 'default'}${hub ? '-hub' : ''}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            const STEP = 14, near = (a, b, by = 2) => Math.abs(a - b) <= by, say = ' ' + JSON.stringify(g);
            assert.ok(g.rows.some(r => r.kind === 'team') && g.rows.some(r => r.kind === 'folder'), at + ': a team and a folder' + say);
            for (const r of g.rows) {
                assert.ok(r.group !== null, `${at}: each row has its group's name` + say);
                if (width === '200') assert.ok(r.name >= r.group + 5 && r.name <= r.group + STEP + 2, `${at}: in the narrowest sidebar the step gives up to 8 px, the name still right of its ${r.kind}'s name` + say);
                else {
                    assert.ok(near(r.dotL, r.group), `${at}: the status mark sits under the first letter of its ${r.kind}'s name` + say);
                    assert.ok(near(r.name, r.group + STEP), `${at}: an agent's name starts ${STEP} px in from its ${r.kind}'s name` + say);
                }
                assert.ok(near(r.name - r.dotL, STEP), `${at}: the mark is ${STEP} px before the name` + say);
                assert.ok(r.dotIn >= 3, `${at}: the mark stays inside the row` + say);
                if (mobile) assert.ok(r.h >= 44, `${at}: a phone row is a 44 px target` + say);
            }
            const tn = g.rows.find(r => r.kind === 'team').name, td = g.rows.find(r => r.kind === 'team').dotL;
            assert.ok(g.heads.length >= 1 && g.heads.every(x => near(x, tn)), `${at}: "On a task" and "No task" line up with the names` + say);
            assert.ok(g.sleeping.length >= 1 && g.sleeping.every(x => near(x, tn)) && g.moon.every(x => near(x, td + 4.5, 3)), `${at}: the sleeping-agents line's words line up with the names, its moon where a mark is` + say);
        }
        await ev(`localStorage.removeItem('coral-sidebar-width'); document.body.classList.remove('cloud-mode'); true`);
        console.log('PASS agent rows: the mark under the group name, the name 14 px in, for teams and folders');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
