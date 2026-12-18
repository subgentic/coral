// A goal's page is drawn again when its tasks change. The keyboard stays on the control of a task row it was on (the row's check, its name), never jumping to the "State" filter (task #27135, Beta walk 3 item 5).
// The goals list keeps it on the 'Tasks with no goal' row, which has no goal id (task #27514).
// The page is drawn again by the live feed (the goals counter), well inside the 30 s safety read (task #27524).
// Real board, goal and tasks on the isolated dev server, at 1280.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD } = await connect();
    const B = 'gf-' + Date.now().toString(36);
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    // No install(): it detaches the live feed (for suites that mock agents), and this page is then drawn again only by its 30 s safety read, which raced the 30 s wait below (task #27524).
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings', 'feed'); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await load('/');
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator', session_name: 'o-' + B })).status < 300);
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Keep the keyboard', outcome: 'o', done_when: 'd' }); assert.equal(g.status, 201);
        const G = g.body.id;
        assert.equal((await api('PATCH', `/api/board/${B}/goals/${G}`, { subscriber_id: 'Operator', state: 'active' })).status, 200);
        const add = async title => { const t = await api('POST', `/api/board/${B}/tasks`, { title, body: 'x', created_by: 'orch', priority: 'medium', assigned_to: 'Operator', goal_id: G }); assert.ok(t.status < 300, JSON.stringify(t)); return t.body.id || t.body.task.id; };
        const T = await add('The task the keyboard is on'); await add('Another task');
        await load(`/team/${B}/goals/${G}`);
        const row = `#team-panel-goals .goal-list .ir-row[data-task-id="${T}"]`;
        await waitFor(`!!document.querySelector('${row} [data-ir-ctl=select]')`, 'the task row and its check', 15000);
        for (const [what, ctl] of [['the check', '[data-ir-ctl=select]'], ['the title', '.ir-name']]) {
            await ev(`window.__old = document.querySelector('${row} ${ctl}'); window.__old.focus(); true`);
            const title = 'Added while on ' + what;
            const t0 = Date.now(); await add(title);
            await waitFor(`[...document.querySelectorAll('#team-panel-goals .goal-list .ir-name')].some(n => n.textContent.includes(${JSON.stringify(title)}))`, 'the page is drawn again with the new task', 30000);
            const took = Date.now() - t0; assert.ok(took < 15000, `the live feed draws the new task (the goals counter moved), not the 30 s safety read: ${took} ms`);
            await waitFor(`!window.__old.isConnected`, 'the old row is gone', 5000);
            const held = await ev(`(() => { const a = document.activeElement; return { row: a.closest('.ir-row')?.dataset.taskId || null, is: a.matches('${ctl}'), what: a.tagName + ' ' + a.className + ' ' + (a.textContent || '').slice(0, 40) }; })()`);
            assert.ok(held.row === String(T) && held.is, `the keyboard stays on ${what} of task ${T}: ${JSON.stringify(held)}`);
        }
        // The goals list: the 'Tasks with no goal' row has no goal id, so a redraw finds the row itself again in its own row (task #27514, UI Accessibility on 571bc52f7d), also when the redraw changes its count, which is its text (task #27528, UI Accessibility on 72259dfe71).
        const nt = await api('POST', `/api/board/${B}/tasks`, { title: 'A task with no goal', body: 'x', created_by: 'orch', priority: 'medium', assigned_to: 'Operator' }); assert.ok(nt.status < 300, JSON.stringify(nt));
        await load(`/team/${B}/goals`);
        const NG = `#team-panel-goals .ir-row[data-row-key="no-goal"]`;
        await waitFor(`!!document.querySelector('${NG}')`, 'the Tasks with no goal row', 15000);
        await ev(`window.__old = document.querySelector('${NG}'); window.__old.focus(); true`);
        const focusedRow = await ev(`document.activeElement === window.__old`); assert.ok(focusedRow, 'the no-goal row takes the keyboard');
        const before = await ev(`window.__old.textContent`); const t1 = Date.now();
        const nt2 = await api('POST', `/api/board/${B}/tasks`, { title: 'A second task with no goal', body: 'x', created_by: 'orch', priority: 'medium', assigned_to: 'Operator' }); assert.ok(nt2.status < 300, JSON.stringify(nt2)); // the row's text is its count, so the redraw below changes it (task #27528)
        assert.equal((await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'A second goal', outcome: 'o', done_when: 'd' })).status, 201); // a task with no goal does not move the goals counter; the new goal does, and its redraw carries the new count
        await waitFor(`document.querySelector('#team-panel-goals')?.textContent.includes('A second goal') && (document.querySelector('${NG}')?.textContent ?? ${JSON.stringify(before)}) !== ${JSON.stringify(before)}`, 'the goals list is drawn again with the new goal and the new no-goal count', 30000);
        assert.ok(Date.now() - t1 < 15000, `the live feed draws the new goal and count, not the 30 s safety read: ${Date.now() - t1} ms`);
        await waitFor(`!window.__old.isConnected`, 'the old no-goal row is gone', 5000);
        const ng = await ev(`(() => { const a = document.activeElement; return { key: a.dataset?.rowKey || a.closest('.ir-row')?.dataset.rowKey || null, row: a.matches('.ir-row'), what: a.tagName + ' ' + a.className + ' ' + (a.textContent || '').slice(0, 40) }; })()`);
        assert.ok(ng.key === 'no-goal' && ng.row, `the keyboard stays on the Tasks with no goal row: ${JSON.stringify(ng)}`);
        console.log('PASS a goal page redraw keeps the keyboard on the task row control it was on, and the goals list keeps it on the Tasks with no goal row');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
