// One task row (#7737, UI/UX's design, task_row.js): the same task reads the same wherever it is listed: the team page's Tasks tab, the Inbox's Tasks group and a goal's task column. On a desktop a table: State (the one chip), Task (the id in tertiary before the title,
// the title the row's one button), Assigned to, Goal (a link of its own), Priority (a word), Updated; on a phone the column: two lines in a 44 px row (id and title, then the chip, who, and the priority only when High). Real board on
// the isolated dev server, removed again.
const assert = require('node:assert/strict');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const B = 'tr-' + Date.now().toString(36);
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; const fs = require('node:fs'); fs.mkdirSync(d, { recursive: true }); await ev(`new Promise(r => setTimeout(r, 400))`); /* sleep-ok: a screenshot waits out transitions */ fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const load = async (w, mobile) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await showTasksTab(Page); // the Tasks tab is shown again for this suite (#22109)
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'tasks' }); true`);
            await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length >= 5`, 'the tasks', 15000);
        };
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); // the page first: the board is made through its own fetch
        for (const [id, jt] of [['orch', 'Orchestrator'], ['dev', 'Developer']]) assert.equal((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: jt })).status, 200);
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'One row everywhere', outcome: 'x', done_when: 'y' }); assert.equal(g.status, 201);
        const goal = g.body.id;
        const mk = async (title, assigned, priority) => (await api('POST', `/api/board/${B}/tasks`, { title, body: 'Text of ' + title, created_by: 'orch', priority, goal_id: goal, ...(assigned ? { assigned_to: assigned } : {}) })).body;
        const first = await mk('Build the column', 'dev', 'high'); await mk('Review the patch', 'orch', 'medium'); await mk('A very long title that a table cell cuts with an ellipsis instead of wrapping it onto four lines of text in a narrow window', '', 'low'); await mk('Fourth task', 'dev', 'medium'); await mk('Mine to do', 'Operator', 'high');
        assert.equal((await api('POST', `/api/board/${B}/tasks/claim`, { subscriber_id: 'dev', task_id: first.id || first.task.id })).status, 200); // the server's ids are not ours: this board's first task, whatever number it has

        console.log('1. Desktop: the data table');
        await load(1280, false);
        const t = await ev(`(() => { const tb = document.querySelector('#team-panel-tasks .ir-list'); const rows = [...tb.querySelectorAll('.ir-row[data-task-id]')].map(r => ({ id: (r.querySelector('.ir-id') || {}).textContent, chip: (r.querySelector('.ir-status') || {}).textContent, when: (r.querySelector('.ir-time') || {}).textContent, h: Math.round(r.getBoundingClientRect().height), nameH: Math.round((r.querySelector('.ir-name') || r).getBoundingClientRect().height), text: r.textContent }));
            const long = tb.querySelectorAll('.ir-row[data-task-id] .ir-name')[3]; const cs = long && getComputedStyle(long);
            return { heads: [...tb.querySelectorAll('.ir-head .ir-head-text')].map(h => h.textContent.trim()).filter(Boolean), rows, ellipsis: cs && cs.textOverflow + ' ' + cs.whiteSpace, goalLink: !!tb.querySelector('.ir-link[data-goal-link]') }; })()`);
        // the Tasks rows (task #22464, mock v4): the number is part of the row's name; one head per column
        for (const h of ['Task', 'Goal', 'Agent', 'Status', 'Updated']) assert.ok(t.heads.includes(h), `the columns include ${h} (no Priority, #8784) ` + JSON.stringify(t.heads));
        assert.ok(t.rows.every(r => /^task #\d+$/.test(r.id)), 'the task number is named separately from the title ' + JSON.stringify(t.rows[0]));
        const words = t.rows.map(r => r.chip);
        assert.ok(words.every(w => ['Queued', 'In progress', 'Blocked', 'In review', 'Done'].includes(w)), 'one word set for state ' + JSON.stringify(words));
        assert.ok(words.includes('In progress') && words.includes('Queued'), 'the claimed task is In progress, the others Queued ' + JSON.stringify(words));
        assert.ok(!t.rows.some(r => /\b(High|Low)\b/.test(r.text)), 'no priority word in a row ' + JSON.stringify(t.rows.map(r => r.text)));
        assert.ok(t.rows.every(r => /ago|now|just now|today|yesterday|[A-Z][a-z]{2} \d/.test(r.when)), 'Updated says when ' + JSON.stringify(t.rows.map(r => r.when)));
        assert.equal(t.ellipsis, 'ellipsis nowrap', 'a long title is cut with an ellipsis');
        // task #22901 round 2 (approved): at a mouse every item row keeps a fixed third line for its hover buttons, so a row is no longer 48 px; it must still be one height and its title one line
        assert.ok(t.rows.every(r => r.h === t.rows[0].h && r.nameH <= 24), 'every row is one height and its title one line, not wrapped ' + JSON.stringify(t.rows.map(r => [r.h, r.nameH])));
        assert.ok(t.goalLink, 'the goal is a link');
        await shot('task-row-desktop');
        // the goal link keeps its own click; the rest of the row opens the task
        await ev(`document.querySelector('#team-panel-tasks .ir-link[data-goal-link]').click(); true`);
        await waitFor(`!!document.querySelector('.goal-split') || !!document.getElementById('goals-detail-title')`, 'the goal opened', 10000);
        await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'tasks' }); true`);
        await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length >= 5`, 'the tasks again', 10000);
        await ev(`document.querySelector('#team-panel-tasks .ir-row[data-task-id] .ir-name').click(); true`);
        await waitFor(`!!document.getElementById('team-task-title')`, 'the task page from a click on the row', 10000);
        console.log('   ✓');

        console.log('2. Phone: the shared phone form (#12230): edge-to-edge two-line mail rows, the state at the right');
        await load(390, true);
        await waitFor(`!!document.querySelector('#team-panel-tasks .ir-list:not(.ir-table)')`, 'the phone form: mail rows');
        const p = await ev(`(() => { const rows = [...document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]')]; return { head: !!document.querySelector('#team-panel-tasks .ir-head')?.getClientRects().length, n: rows.length, h: rows.map(r => Math.round(r.getBoundingClientRect().height)), titles: rows.map(r => (r.querySelector('.ir-name') || {}).textContent), states: rows.map(r => (r.querySelector('.ir-status') || {}).textContent), over: document.documentElement.scrollWidth - innerWidth }; })()`);
        assert.equal(p.head, false, 'no header row on a phone'); assert.ok(p.n >= 5 && p.h.every(h => h >= 44), 'every row is at least 44 px ' + JSON.stringify(p.h));
        assert.ok(p.titles.every(t => t && !t.replace(/^#\d+/, '').startsWith('#') && t.replace(/^#\d+/, '').trim()) && p.states.includes('In progress'), 'each row is its title and its state at the right ' + JSON.stringify(p));
        assert.ok(p.over <= 1, 'no sideways scroll ' + p.over);
        await shot('task-row-phone');
        await ev(`document.querySelector('#team-panel-tasks .ir-row[data-task-id]').click(); true`);
        await waitFor(`!!document.getElementById('team-task-title')`, 'the task page from the phone row', 10000);
        console.log('   ✓');

        // the same row in the Inbox's Tasks group (my tasks) and in the goal's column
        const word = (rowSel, chip) => `[...document.querySelectorAll('${rowSel}')].map(r => r.querySelector('${chip}').textContent)`;
        for (const [w, mobile, label] of [[1280, false, 'desktop'], [390, true, 'phone']]) {
            console.log(`3. The Inbox's Tasks group, ${label}`);
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('tasks')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .dt-table tbody tr').length >= 1`, 'the inbox tasks', 15000);
            if (mobile) await waitFor(`!!document.querySelector('#group-table-view .dt-box.dt-folded')`, 'the Inbox table folds on a phone', 5000);
            const ib = await ev(`(() => { const rows = [...document.querySelectorAll('#group-table-view .dt-table tbody tr')]; const box = document.querySelector('#group-table-view .dt-box'); return { folded: box.classList.contains('dt-folded'), heads: [...document.querySelectorAll('#group-table-view th')].map(h => h.textContent.replace(/[↑↓↕]/g, '').trim()).filter(Boolean), n: rows.length, words: rows.map(r => (r.querySelector('.dt-state') || r.querySelector('.dt-mail-snippet')).textContent), noId: rows.every(r => !r.querySelector('.dt-id') && /^Task #\\d+$/.test((r.querySelector('.dt-title-cell') || {}).title || 'Task #' + r.querySelector('.dt-mail-open').dataset.taskId)), h: rows.map(r => Math.round(r.getBoundingClientRect().height)) }; })()`);
            assert.equal(ib.n, 1, 'one task is assigned to the operator ' + JSON.stringify(ib)); assert.deepEqual(ib.words, ['Queued'], 'the same word as the Tasks tab (not "Open") ' + JSON.stringify(ib)); assert.ok(ib.noId, 'no number before the title; it is the hover title (#8784) ' + JSON.stringify(ib));
            if (mobile) assert.ok(ib.folded && ib.h.every(h => h >= 44), 'a phone: a mail row (#9545), 44 px or more ' + JSON.stringify(ib)); else assert.deepEqual(ib.heads, ['State', 'Task', 'Team', 'Updated'], 'a desktop: the table ' + JSON.stringify(ib));
            await shot(`task-row-inbox-${label}`);
            console.log('   ✓');
        }
        console.log('4. The goal\'s column');
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'goals', item: ${goal} }); true`);
            await waitFor(`!!document.querySelector('.goal-split')`, 'the goal page', 15000);
            // the goal's Tasks tab draws the team Tasks tab's shared rows (task #23710): it opens on Open, and all five tasks here are open
            await waitFor(`document.querySelectorAll('.goal-list .ir-row[data-task-id]').length >= 5`, 'the goal list', 10000);
            const gc = await ev(`(() => { const rows = [...document.querySelectorAll('.goal-list .ir-row[data-task-id]')]; return { n: rows.length, words: [...new Set(rows.map(r => (r.querySelector('.ir-status') || {}).textContent))].sort(), ids: rows.map(r => (r.querySelector('.ir-id') || {}).textContent), titles: rows.map(r => (r.querySelector('.ir-mode-title') || r.querySelector('.ir-name') || {}).textContent || ''), priority: rows.filter(r => /\\b(High|Low)\\b/.test(r.textContent)).length, head: [...document.querySelectorAll('.goal-list .ir-head-text')].some(h => /priority/i.test(h.textContent)), h: rows.map(r => Math.round(r.getBoundingClientRect().height)), nameH: rows.map(r => Math.round((r.querySelector('.ir-name') || r).getBoundingClientRect().height)), over: document.documentElement.scrollWidth - innerWidth }; })()`);
            assert.equal(gc.n, 5, 'the goal\'s five tasks ' + JSON.stringify(gc));
            assert.deepEqual(gc.words, ['In progress', 'Queued'], 'the same word set ' + JSON.stringify(gc));
            assert.ok(gc.titles.some(t => /Build the column$/.test(t)) && gc.titles.some(t => /Fourth task$/.test(t)), 'the rows are the goal\'s tasks ' + JSON.stringify(gc.titles));
            if (!mobile) assert.ok(gc.ids.every(id => /^task #\d+$/.test(id)), 'the task number stays reachable, as on the Tasks tab ' + JSON.stringify(gc.ids));
            assert.equal(gc.priority, 0, 'no priority word in the goal column'); assert.equal(gc.head, false, 'no Priority heading');
            if (mobile) assert.ok(gc.h.every(h => h >= 44) && gc.over <= 1, 'a phone: rows of 44 px or more, no sideways scroll ' + JSON.stringify(gc));
            else assert.ok(gc.h.every(h => h === gc.h[0]) && gc.nameH.every(h => h <= 24), 'one height a row and its title one line (#8914) ' + JSON.stringify(gc));
            await shot(`task-row-goal-column-${mobile ? 'phone' : 'desktop'}`);
        }
        console.log('   ✓');
        console.log('PASS One task row: the Tasks tab as a table and as the phone column');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
