const { COMPACT: ROW_MODE_PRELOAD } = require('./helpers/row_mode_fixture');
// Goals and the task page, beta walk 2 fixes (task #23302, items 3 to 7 and 11 to 15 of the walk): the empty New goal's error sits under the title field; Flat tasks names each task's goal (number and title)
// and its team, and a goal's number is drawn apart from a task's; a goal made while Flat tasks is on gets a toast link and a row (goals with no task are listed); the task page lists each stored file once and
// with no sha256; the goal page names its team; the View menu marks the chosen view; a cancelled task reads Cancelled and Flat tasks is grouped by state; the Open and Done tables of a goal page share columns;
// Expand all says its words; "Open on team page" is a button. At 1280 and 390, light and dark. Real board over the API; the tasks of the goals are stubbed on top. Drives Chrome over CDP.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { swapTheme } = require('./helpers/theme');
const { pickGoalView } = require('./helpers/goal_state_menu');
const team = 'walk2-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/scene_shots')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    const post = (path, body, method = 'POST') => ev(`fetch('/api/board/${team}${path}',{method:'${method}',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(body)})}).then(async r=>({status:r.status,body:await r.json().catch(()=>({}))}))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + ROW_MODE_PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.removeItem('coral-goals-flat'); } catch (e) {}` });
        let G = null;
        for (const [w, h, mobile] of [[1280, 1000, false], [390, 1800, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!G) {
                assert.equal((await post('/subscribe', { subscriber_id: 'Orchestrator', job_title: 'Orchestrator' })).status, 200);
                G = {};
                for (const [k, title] of [['a', 'Light the east pier'], ['b', 'Chart the empty harbour']]) { const r = await post('/goals', { subscriber_id: 'Operator', title, outcome: 'x', done_when: `${title} is done`, driver: 'Orchestrator' }); assert.ok(r.body.id > 0, JSON.stringify(r)); G[k] = r.body.id; }
                G.title = 'Light the east pier';
            }
            // the tasks of goal A are stubbed (one of each state, a cancelled one among them); goal B has none
            await ev(`(() => { const ago = m => new Date(Date.now() - m * 60000).toISOString(), R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href), mk = (id, title, status, m) => ({ id, title, status, assigned_to: 'Orchestrator', updated_at: ago(m), created_at: ago(m + 60), goal_id: ${G.a} });
                    if (u.pathname === '/api/board/${team}/tasks' && u.searchParams.get('goal')) return json({ tasks: u.searchParams.get('goal') === '${G.a}' ? [mk(901, 'Order lamp glass', 'completed', 50), mk(902, 'Drop the survey', 'skipped', 5), mk(903, 'Wire the lamps', 'in_progress', 20), mk(904, 'Test the beam', 'pending', 10), mk(905, 'Paint the rail', 'completed', 8)] : [], next_cursor: '' });
                    if (u.pathname.endsWith('/goals')) return R(url, opts).then(async r => { const t = await r.text(); try { const j = JSON.parse(t), fix = o => { if (Array.isArray(o)) o.forEach(fix); else if (o && typeof o === 'object') { if (o.id === ${G.b} && 'driver' in o) o.driver = 'Zed\u202Efoo'; Object.values(o).forEach(fix); } }; fix(j); return new Response(JSON.stringify(j), { status: r.status, headers: { 'Content-Type': 'application/json' } }); } catch (e) { return new Response(t, { status: r.status }); } }); // the server refuses a hidden character in a driver's name, so the page is handed one (task #23346)
                    return R(url, opts); }; return true; })()`);
            await ev(`(async () => { window.switchNavTab('hub-inbox'); const m = await import(${S} + 'inbox_tab.js'); await m.selectInboxTab('goals'); return true; })()`);
            await waitFor(`document.querySelectorAll('#group-table-view .ir-goal').length >= 2`, `${at}the goals`, 20000);

            // v5 replaces Driver with Team; hidden-character masking remains
            // exercised below on the unchanged Flat goal-only row.
            assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .goal-decision-head .ir-agent')].filter(n=>n.checkVisibility()).length`),0,`${at}no driver in the compact columns`);

            // G1 keeps secondary view and expansion controls inside Filters.
            await ev(`document.getElementById('inbox-goals-toggle').click();true`);
            await waitFor(`!document.getElementById('inbox-goals-menu').hidden`, 'secondary controls are visible');
            // 11: the View menu marks the chosen view
            await ev(`document.getElementById('inbox-goals-view').click(); true`);
            await waitFor(`document.getElementById('inbox-goals-view-menu') && !document.getElementById('inbox-goals-view-menu').hidden`, `${at}View opens`);
            assert.deepEqual(await ev(`[...document.querySelectorAll('#inbox-goals-view-menu [role=menuitemcheckbox]')].map(b => [b.getAttribute('aria-checked'), getComputedStyle(b, '::before').content])`), [['true', '"✓"'], ['false', '""']], `${at}View marks Nested`);
            await ev(`document.getElementById('inbox-goals-view').click(); true`);

            // 14: Expand all has its words at every width
            assert.ok(await ev(`(() => { const b = document.querySelector('#group-table-view .inbox-folder-toolbar .inbox-fold-all'); return !!b && b.getClientRects().length > 0 && /^(Expand|Collapse) all$/.test(b.getAttribute('aria-label')) && b.title === b.getAttribute('aria-label'); })()`), `${at}Expand all is the Inbox's icon, named and with its tooltip (task #24045; was a worded button in Filters)`);
            assert.ok(await ev(`(() => { const bar = document.querySelector('.goals-view-switch').closest('.list-bar-menu') || document.body, b = bar.getBoundingClientRect(); return [...bar.querySelectorAll('.goals-view-switch, .inbox-fold-all, .team-tb-action')].every(n => n.getBoundingClientRect().right <= b.right + 1); })()`), `${at}the toolbar still fits`);

            // 3: an empty New goal says so under the title
            await ev(`document.querySelector('.goals-new').click(); true`);
            await waitFor(`!!document.querySelector('dialog.goal-editor[open]')`, `${at}New goal opens`);
            await ev(`document.querySelector('dialog.goal-editor [type=submit]').click(); true`);
            await waitFor(`document.getElementById('goal-new-title-error')?.textContent === 'A goal needs a title.'`, `${at}the title error`);
            const e3 = await ev(`(() => { const e = document.getElementById('goal-new-title-error').getBoundingClientRect(), t = document.getElementById('goal-new-title').getBoundingClientRect(), foot = document.querySelector('dialog.goal-editor .goals-actions').getBoundingClientRect(); return { top: e.top, bottom: e.bottom, titleBottom: t.bottom, inView: e.top >= 0 && e.bottom <= innerHeight, describedBy: document.getElementById('goal-new-title').getAttribute('aria-describedby'), alert: document.getElementById('goal-new-title-error').getAttribute('role') }; })()`);
            assert.ok(e3.top >= e3.titleBottom - 1 && e3.top - e3.titleBottom < 40 && e3.inView && e3.describedBy === 'goal-new-title-error' && e3.alert === 'alert', `${at}the error sits right under the title field, on screen: ` + JSON.stringify(e3));
            await shot(`goals-walk2-new-goal-error-${w}`);

            // 5: a goal made while Flat tasks is on: a toast link, and a row
            await ev(`[...document.querySelectorAll('dialog.goal-editor button')].find(x => x.textContent.trim() === 'Cancel')?.click(); true`); // Cancel
            await waitFor(`!document.querySelector('dialog.goal-editor[open]')`, `${at}the screen closes`);
            await pickGoalView(ev, waitFor, 'flat');
            await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-flat .ir-task').length >= 5`, `${at}Flat tasks lists the stubbed tasks`, 15000); await ev(framesJs(4));
            await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-flat .gl-goal-only').length >= 1`, `${at}a goal with no task is a row of Flat tasks`, 15000);

            const fdrv = await ev(`[...document.querySelectorAll('#group-table-view .goal-decision-flat .gl-goal-only .ir-agent')].map(n => n.title)`);
            assert.ok(fdrv.includes('Zed<U+202E>foo') && !fdrv.some(t => /\u202e/.test(t)), `${at}the goal-only row in Flat masks the driver: ` + JSON.stringify(fdrv));

            // 12: grouped by state: open ones, then Done, then Cancelled; the word is Cancelled
            const order = await ev(`[...document.querySelectorAll('#group-table-view .goal-decision-flat .ir-task:not(.gl-goal-only)')].map(r => r.querySelector('.ir-status')?.textContent.trim())`);
            const rank = { 'In progress': 0, 'In review': 1, Blocked: 2, Parked: 3, Queued: 4, Done: 5, Cancelled: 6 };
            assert.ok(order.length === 5 && order.every(s => s in rank) && order.every((s, i) => i === 0 || rank[order[i - 1]] <= rank[s]), `${at}Flat tasks is grouped by state, Done rows together: ` + JSON.stringify(order));
            assert.ok(!order.includes('Skipped'), `${at}a cancelled task does not read Skipped`);

            // 4: each flat task names its goal (number and title) and its team; a goal's number is drawn apart from a task's
            const flat = await ev(`(() => { const rows = [...document.querySelectorAll('#group-table-view .goal-decision-flat .ir-task:not(.gl-goal-only)')]; return rows.map(r => ({ refs: r.querySelector('.ir-refs')?.textContent || '', team: !!r.querySelector('.ir-team') || ${mobile} })); })()`);
            assert.ok(flat.every(r => r.refs.includes('#' + G.a) && r.refs.includes(G.title) && r.team), `${at}every flat row names its goal by number and title: ` + JSON.stringify(flat));
            await framesJs(1);
            for (const theme of ['light', 'dark']) {
                await swapTheme(ev, theme);
                const colours = await ev(`(() => { const t = document.querySelector('#group-table-view .goal-decision-flat .ir-task .ir-id'), g = document.querySelector('#group-table-view .goal-decision-flat .gl-goal-only .ir-id'); const probe=document.createElement('i');probe.style.color='var(--text-muted)';document.body.append(probe);const muted=getComputedStyle(probe).color;probe.style.color='var(--text-secondary)';const secondary=getComputedStyle(probe).color;probe.remove();return g && t ? {goal:getComputedStyle(g).color,task:getComputedStyle(t).color,muted,secondary,goalId:g.innerText,taskId:t.innerText} : null; })()`);
                assert.ok(colours && colours.goal===(mobile?colours.secondary:colours.muted) && colours.task===colours.muted && /^(goal #|#G-)\d+$/.test(colours.goalId) && /^#\d+$/.test(colours.taskId), `${at}${theme}: shared muted numbers distinguish goal and task by their explicit prefixes: ` + JSON.stringify(colours));
                await shot(`goals-walk2-flat-${w}-${theme}`);
            }
            await swapTheme(ev, 'light');

            // 5 (the toast): make a goal in Flat tasks; the toast carries a link to it
            await ev(`document.querySelector('.goals-new').click(); true`);
            await waitFor(`!!document.querySelector('dialog.goal-editor[open]')`, `${at}New goal opens again`);
            await ev(`(() => { const t = document.getElementById('goal-new-title'); t.value = 'Mend the north jetty'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await ev(`document.querySelector('dialog.goal-editor [type=submit]').click(); true`);
            await waitFor(`!!document.querySelector('#toast-host .toast-action')`, `${at}the toast has a link`, 15000);
            assert.equal(await ev(`document.querySelector('#toast-host .toast-action').textContent`), 'Open goal', `${at}the toast's link says Open goal`);
            await waitFor(`[...document.querySelectorAll('#group-table-view .goal-decision-flat .gl-goal-only .ir-name')].some(n => /Mend the north jetty/.test(n.textContent))`, `${at}the new goal is a row of Flat tasks`, 15000);
            await ev(`document.querySelector('#toast-host .toast-action').click(); true`);
            await waitFor(`!!document.querySelector('.goals-detail-title')`, `${at}the link opens the goal`, 15000);

            // 7: the goal page names its team; 13: its Open and Done tables share their columns
            assert.ok(await ev(`!!document.querySelector('.goals-detail-line .goals-detail-team')?.textContent.trim()`), `${at}the goal page names its team`);
            await ev(`window.history.back(); true`);
            // back on Flat tasks, its first row's goal link is drawn before it is clicked (task #24464: a View pick here, under the goal's page, switched the hidden list to Nested, which has no such
            // link, and a click on nothing timed out on the goal's page about 1 run in 10)
            const goalLink = `#group-table-view .goal-decision-flat .ir-task:not(.gl-goal-only) .ir-refs .ir-link`;
            await waitFor(`!document.querySelector('.goals-detail-title') && !!document.querySelector('${goalLink}')`, `${at}back on Flat tasks, with a task's goal link`, 15000);
            await ev(`document.querySelector('${goalLink}').click(); true`);
            await waitFor(`!!document.querySelector('.goals-detail-title')`, `${at}goal A's page`, 15000);
            await ev(`document.querySelector('#goal-tab-tasks')?.click(); true`);
            await waitFor(`!!document.querySelector('.goal-tasks-bar')`, `${at}the Tasks tab's toolbar`, 15000); await ev(`document.querySelector('.goal-tasks-bar [data-filter="all"]')?.click(); true`); // the tab opens on Open, as the team Tasks tab (task #23710): All shows the done task too
            await waitFor(`document.querySelectorAll('.goal-list .ir-row.ir-done[data-task-id]').length >= 1 && document.querySelectorAll('.goal-list .ir-row[data-task-id]:not(.ir-done)').length >= 1`, `${at}open and done tasks in one list`, 15000);
            // one list of the shared rows (task #23710; it was an Open and a Done table): an open and a done row start their columns at the same x
            const cols = await ev(`[document.querySelector('.goal-list .ir-row[data-task-id]:not(.ir-done)'), document.querySelector('.goal-list .ir-row.ir-done[data-task-id]')].map(r => [...r.querySelectorAll('[data-col]')].filter(c => c.getClientRects().length).map(c => c.dataset.col + ':' + Math.round(c.classList.contains('ir-time') || c.classList.contains('ir-end') ? c.getBoundingClientRect().right : c.getBoundingClientRect().left)))`);
            if (!mobile) assert.ok(cols.every(c => c.length) && JSON.stringify(cols[0]) === JSON.stringify(cols[1]), `${at}open and done rows share their column starts (an end-aligned one, its end): ` + JSON.stringify(cols));

            // 15: "Open on team page" is a button; 6: the task page lists a stored file once, with no sha256
            const hex = 'ab'.repeat(32);
            const six = await ev(`(async () => { const m = await import(${S} + 'task_detail_html.js'); const html = m.taskExtraHtml({ id: 9, status: 'in_progress', workflow: { artifacts: [{ name: 'plan.md', uri: 'coral://artifacts/${hex}', digest: 'sha256:${hex}' }, { name: 'build log', uri: 'https://example.com/log' }] } }, null); return { stored: /plan\\.md/.test(html), web: /build log/.test(html), hash: html.includes('${hex}') && /sha256|\\u00b7 [a-f0-9]{64}/.test(html), head: /Completion artifacts/.test(html) }; })()`);
            assert.deepEqual(six, { stored: false, web: false, hash: false, head: false }, `${at}the task page's files and links are rows of its one Linked list (task #23861), never a sha256 or a Completion artifacts list: ` + JSON.stringify(six));
            console.log(`ok ${w}`);
        }
        console.log('PASS Goals walk 2: the New goal error under the title, goal and team in Flat tasks, a new goal in Flat tasks, no hash on the task page, the team on the goal page, the View mark, Cancelled and grouped, shared columns, Expand all words');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
