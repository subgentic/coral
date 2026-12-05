// After a second goal: Active excludes finished goals; All retains them. The Tasks All view groups finished and queued tasks by goal. Real server, an isolated board removed afterward.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'g2-' + Date.now().toString(36);
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const open = async (path, what) => { await Page.navigate({ url: BASE + path }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await waitFor(what, path, 20000); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator' })).status < 300);
        const g1 = (await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Habit tracker', outcome: 'First app', done_when: 'It runs', state: 'active' })).body.id;
        const t1 = (await api('POST', `/api/board/${B}/tasks`, { title: 'Build the habit page', created_by: 'orch', goal_id: g1 })).body;
        assert.equal((await api('POST', `/api/board/${B}/tasks/${t1.id}/complete`, { subscriber_id: 'orch', message: 'built' })).status, 200); // finished: the board lists it after the open tasks, so goal 1's two tasks are not side by side unless the page groups them (#15364)
        assert.equal((await api('POST', `/api/board/${B}/goals/${g1}/close`, { subscriber_id: 'Operator', reason: 'shipped' })).status, 200);
        const rows = () => ev(`[...document.querySelectorAll('#team-panel-goals .goal-decision-head')].map(r => ({ group: r.classList.contains('dt-group'), text: r.textContent.replace(/\\s+/g, ' ').trim() }))`);
        // Active 0 contains no finished goals; All still offers the finished work (#17625).
        await open(`/team/${B}/goals`, `document.querySelectorAll('#team-panel-goals .goal-decision-head').length > 0 || /No active goals/.test(document.body.innerText)`);
        let r = await rows();
        assert.equal(r.filter(x => !x.group).length, 0, 'Active 0 has no completed goal rows');
        assert.ok(/No active goals/.test(await ev(`document.body.innerText`)));
        await waitFor(`!!document.querySelector('#team-panel-goals .filter-menu [data-filter="all"]')`, 'the State menu'); await ev(`document.querySelector('#team-panel-goals .filter-menu [data-filter="all"]').click(); true`); // the State menu's choice (task #24554)
        await waitFor(`/Habit tracker/.test(document.getElementById('team-panel-goals').textContent)`, 'All retains the finished goal');
        // a second goal with a new task
        const g2 = (await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Habit tracker with reminders', outcome: 'Second app', done_when: 'It reminds', state: 'active' })).body.id;
        await api('POST', `/api/board/${B}/tasks`, { title: 'Add reminders', created_by: 'orch', goal_id: g2 });
        await api('POST', `/api/board/${B}/tasks`, { title: 'Polish the habit page', created_by: 'orch', goal_id: g1 }); // made after goal 2's task: the groups still go goal 1, goal 2 (#15364)
        await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Idea for later', state: 'proposed' }); // a goal the default list does not show: the badge is not the count of all goals
        await open(`/team/${B}/goals`, `document.querySelectorAll('#team-panel-goals .goal-decision-head').length >= 1`);
        await waitFor(`!!document.querySelector('#team-panel-goals .filter-menu [data-filter="active"]')`, 'the State menu'); await ev(`document.querySelector('#team-panel-goals .filter-menu [data-filter="active"]').click(); true`); // the State menu's choice (task #24554) // the All the person chose above is remembered in this browser: Active is chosen again here (#17625)
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-decision-head').length === 3`, 'Active lists the two active goals, a task added to the closed goal reopens it (c8b19f6bc6), and the backlog goal under them (task #23898)');
        await waitFor(`!!document.querySelector('#team-panel-goals .filter-menu [data-filter="all"]')`, 'the State menu'); await ev(`document.querySelector('#team-panel-goals .filter-menu [data-filter="all"]').click(); true`); // the State menu's choice (task #24554)
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-decision-head').length === 3`, 'All includes all three goals');
        r = await rows();
        assert.ok(r.some(x => !x.group && /Habit tracker with reminders/.test(x.text)) && r.some(x => !x.group && /Habit tracker/.test(x.text) && !/reminders/.test(x.text)), 'All retains every goal: ' + JSON.stringify(r));
        const badge = await ev(`(document.querySelector('#team-tab-goals .team-tab-count') || {}).textContent`);
        assert.equal(badge, '3', 'the badge counts open goals (the two active ones, the reopened goal 1 among them, and the proposed one): ' + badge);
        // All searches include a finished goal when its title matches.
        const search = async text => { await ev(`(() => { const i = document.querySelector('#team-panel-goals input[type=search], #team-panel-goals input[placeholder="Search goals"]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); };
        await search('reminders');
        await waitFor(`![...document.querySelectorAll('#team-panel-goals .goal-decision-head.dt-group')].some(r => /Done/.test(r.textContent))`, 'the Done group hidden by a search that matches no finished goal', 4000);
        await search('Habit tracker');
        await waitFor(`[...document.querySelectorAll('#team-panel-goals .goal-decision-head')].some(r => /Habit tracker/.test(r.textContent) && !/reminders/.test(r.textContent))`, 'All search includes the matching finished goal', 4000);
        await search('');
        // tasks: one group per goal
        await open(`/team/${B}/tasks`, `!!document.querySelector('#team-panel-tasks .filter-menu [data-filter="all"]') && !/Loading tasks/.test(document.getElementById('team-panel-tasks').textContent)`);
        await ev(`document.querySelector('#team-panel-tasks .filter-menu [data-filter="all"]').click(); true`);
        await ev(`document.querySelector('#team-panel-tasks .team-tb-group').click(); true`); // the rows are ungrouped until Group by: Goal (mock v4)
        await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row.tasks-goal').length === 2`, 'All tasks grouped by both goals');
        const heads = await ev(`[...document.querySelectorAll('#team-panel-tasks .ir-row.tasks-goal')].map(r => r.textContent.replace(/\\s+/g, ' ').trim())`);
        assert.ok(heads.length === 2 && /Habit tracker/.test(heads[0]) && /reminders/.test(heads[1]), 'the tasks are grouped by goal: ' + JSON.stringify(heads));
        // Grouped heads retain the exact goal identity separately from their title in shared modes.
        const ids = await ev(`[...document.querySelectorAll('#team-panel-tasks .ir-row.tasks-goal .ir-id')].map(n => n.textContent.trim())`);
        assert.deepEqual(ids, [`goal #${g1}`, `goal #${g2}`], 'both goal heads retain their separate goal number after the title');
        console.log('PASS after a second goal: All retains finished goals and tasks grouped by goal');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
