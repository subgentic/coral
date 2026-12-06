// The Tasks table's Assigned to column is circles, not words (#8492, the operator): the person responsible as one solid circle, then the reviewers as smaller outlined circles (two, then "+N"), and nothing else;
// the whole cell is one image named in words ("Done by Dev, reviewed by QA"), which is also its hover text, so the column is as narrow as its circles. Seeded team with the Tasks answered by the suite, at 1280 and 390
// (CORAL_SCREENSHOT_DIR keeps a shot of each). Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const TEAM = `qa-who8492-${Date.now() % 100000}`;
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const T = (id, title, status, extra) => ({ id, title, status, priority: 'medium', created_by: 'Orchestrator', created_at: '2026-10-25T10:00:00Z', updated_at: '2026-10-26T09:00:00Z', ...extra });
    const TASKS = [T(11, 'Pick the release date', 'pending', { assigned_to: null }), T(12, 'Fix the focus ring', 'in_progress', { assigned_to: 'Frontend Dev' }),
        T(13, 'Review the filter', 'review_pending', { assigned_to: 'Orchestrator', review_requested: true, worked_by: 'Frontend Dev', reviewers: ['QA Engineer', 'UI/UX', 'Security Reviewer'] }),
        T(14, 'Settings forms 6 to 9', 'completed', { assigned_to: 'Orchestrator', completed_by: 'Orchestrator', worked_by: 'Data Science & Dashboarding', reviewers: ['QA Engineer'] }),
        T(15, 'Write the release notes', 'completed', { assigned_to: 'Backend Dev', completed_by: 'Backend Dev', worked_by: 'Backend Dev' })];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/row_preference').COMPACT }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [tag, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await ev(`(async () => { const sc = await import((window.__coralStatic || '/static/') + 'settings_core.js'); sc.clearCustomThemeVars(); sc.applyTheme('dark'); return true; })()`);
            await seed(ev, TEAM); if (mobile) await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
            await ev(`(() => { const real = window.fetch; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href); if (/\\/api\\/board\\/[^/]+\\/tasks$/.test(p.pathname) && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify({ tasks: ${JSON.stringify(TASKS)}, next_cursor: '', total_open: 3, total_completed: 2 }), { status: 200, headers: { 'content-type': 'application/json' } })); return real(u, o); }; return true; })()`);
            await openTeam(ev, waitFor, TEAM).catch(() => {});
            await goTab(ev, settle, 'Tasks'); await waitFor(`document.querySelectorAll('[role=tabpanel]:not([hidden]) .ir-row[data-task-id]').length >= 3`, 'tasks', 10000); await ev(`(() => { const b = [...document.querySelectorAll('[role=tabpanel]:not([hidden]) button, [role=tabpanel]:not([hidden]) option')].find(x => /^All(\\b|\\d)/.test(x.textContent.trim())); if (b && b.tagName === 'BUTTON') b.click(); return !!b; })()`); await waitFor(`document.querySelectorAll('[role=tabpanel]:not([hidden]) .ir-row[data-task-id]').length >= 5`, 'all five tasks', 10000); await settle(500);
            if (mobile) { // a phone's task is a two-line mail row (#12230): the task, then who has it in words, in the row's one button: no Assigned to column, so no circles
                const said = await ev(`[...document.querySelectorAll('[role=tabpanel]:not([hidden]) .ir-row[data-task-id]')].map(r => (r.textContent + ' ' + (r.getAttribute('aria-label') || '')).replace(/\\s+/g, ' ').trim())`);
                assert.ok(said.length >= 5 && said.some(t => /Frontend Dev/.test(t)) && said.every(t => !/\\bundefined\\b/.test(t)), `${tag}: a phone's task rows say who has them in words: ` + JSON.stringify(said));
                await shot('tasks-who-' + tag); continue;
            }
            // the Tasks rows (task #22464, mock v4): one agent cell, the doer's avatar and name; reviewers are not drawn beside it
            const cells = await ev(`[...document.querySelectorAll('[role=tabpanel]:not([hidden]) .ir-row[data-task-id]')].map(r => { const c = r.querySelector('[data-col="agent"]'), a = c.querySelector('[data-ir-ctl=agent]'); return { id: r.dataset.taskId, label: a ? a.getAttribute('aria-label') : null, hover: a ? a.title : null, name: (c.querySelector('.ir-agent-name') || {}).textContent || '', text: a ? '' : c.textContent.trim(), dot: c.querySelectorAll('.ir-agent-dot').length, w: a ? Math.round(a.getBoundingClientRect().width) : 0 }; })`);
            const by = id => cells.find(c => c.id === String(id));
            assert.deepEqual([by(11).text, by(11).dot], ['\u2014', 0], `${tag}: nobody is a dash, no avatar: ${JSON.stringify(by(11))}`);
            const one = by(12); assert.deepEqual([one.label, one.hover, one.dot, one.name], ['Open Frontend Dev', 'Frontend Dev', 1, 'Frontend Dev'], `${tag}: an assignee is one avatar and the name: ${JSON.stringify(one)}`);
            assert.equal(by(13).name, 'Frontend Dev', `${tag}: a task in review shows the one who worked on it`);
            assert.equal(by(14).name, 'Data Science & Dashboarding', `${tag}: a done task shows who did it`);
            assert.equal(by(15).name, 'Backend Dev', `${tag}: and a done task with no reviewers the same`);
            assert.ok(Math.max(...cells.map(c => c.w)) <= 140, `${tag}: the agent (avatar and name) is at most 140 px (8.5rem), the name cut with an ellipsis (${Math.max(...cells.map(c => c.w))} px)`);
            assert.equal(await ev(`document.querySelector('[role=tabpanel]:not([hidden]) .ir-head [data-col="agent"]').textContent.replace(/[^A-Za-z]/g, '')`), 'Agent', 'the head says Agent');
            await shot('tasks-who-' + tag);
            await ev(`(async () => { const sc = await import((window.__coralStatic || '/static/') + 'settings_core.js'); sc.applyTheme('light'); return true; })()`); await settle(400); await shot('tasks-who-' + tag + '-light');
        }
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
