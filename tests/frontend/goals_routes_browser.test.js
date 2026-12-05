// The Goals view against the REAL goals routes (#7113, #7087): goals and tasks are made through the API of the isolated server, then read, opened and created through the view. Checks the answers the
// adapter relies on: the list asked for every state, the rollup's numbers in the sentence, a goal's tasks from tasks?goal=, a refused create's code, a closed goal under Done. Drives Chrome over CDP.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const S = `(window.__coralStatic || '/static/')`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const board = `goals-real-${Date.now()}`;
    const api = (method, path, body) => ev(`fetch('/api/board/${board}${path}', { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }))`);
    const texts = sel => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => e.textContent.replace(/\\s+/g, ' ').trim())`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await api('POST', '/messages', { subscriber_id: 'Operator', as: 'Operator', content: 'a board for goals' });
        const g1 = await api('POST', '/goals', { subscriber_id: 'Operator', title: 'Ship it', done_when: 'it is shipped', outcome: 'Shipped.' });
        assert.equal(g1.status, 201, JSON.stringify(g1)); const id1 = g1.json.id || (g1.json.goal && g1.json.goal.id);
        const g2 = await api('POST', '/goals', { subscriber_id: 'Operator', title: 'Proposed idea', state: 'proposed' });
        assert.equal(g2.status, 201);
        const g3 = await api('POST', '/goals', { subscriber_id: 'Operator', title: 'Already finished' });
        const id3 = g3.json.id || (g3.json.goal && g3.json.goal.id);
        for (const title of ['First task', 'Second task']) { const t = await api('POST', '/tasks', { subscriber_id: 'Operator', title, goal_id: id1 }); assert.ok(t.status < 300, `a task is linked at create: ${JSON.stringify(t)}`); }
        const closed = await api('POST', `/goals/${id3}/close`, { subscriber_id: 'Operator', reason: 'done in a test' });
        assert.equal(closed.status, 200, JSON.stringify(closed));
        console.log('the view reads what the routes answer');
        await ev(`window.switchNavTab('agents'); window.openTeamPage(${JSON.stringify(board)}, { tab: 'goals' }); true`); // the goals are the team page's Goals tab (#8129: the board's Goals face is gone)
        const rows = () => texts('#team-panel-goals .goal-decision-head');
        // the tab opens on Active (#8517): one goal; All lists the three, the closed one too (the list asks for every state)
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-decision-head').length === 2`, 'the tab opens on Active: the active goal and, under it, the backlog (#17625, #23898)', 10000);
        assert.ok(!(await rows()).some(r => /Already finished/.test(r)), 'Active excludes the closed goal');
        await require('./helpers/filter_menu').pickFilter(ev, 'all', '#team-panel-goals'); // the state chips are the State menu (task #24554)
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-decision-head').length === 3`, 'three goals (the closed one too: the list asks for every state)', 10000);
        assert.deepEqual(await ev(`[...document.querySelectorAll('#team-panel-goals .team-tb-filter [role=menuitemcheckbox]')].map(e => e.getAttribute('aria-label'))`), ['All 3', 'Active 1', 'Blocked 0', 'Backlog 1', 'Done 1', 'Dropped 0']);
        assert.ok((await rows()).some(r => r.includes('Ship it') && r.includes('Active') && /0\/2 tasks(?: done)?/.test(r)), 'the rollup\'s numbers: 0 of 2 done ' + JSON.stringify(await rows()));
        await ev(`[...document.querySelectorAll('#team-panel-goals .goal-decision-head')].find(r => r.querySelector('.goal-decision-title')?.textContent === 'Ship it').querySelector('.ir-name').click(); true`);
        await waitFor(`document.querySelectorAll('#team-panel-goals .ir-row[data-task-id]').length >= 2 && /First task/.test(document.getElementById('team-panel-goals').textContent)`, 'the goal\'s two tasks from tasks?goal=', 10000);
        assert.ok((await texts('#team-panel-goals .ir-row[data-task-id] .ir-mode-title')).some(t => /First task$/.test(t)) && (await texts('#team-panel-goals .ir-row[data-task-id] .ir-mode-title')).some(t => /Second task$/.test(t)), 'the goal\'s tasks, as the Tasks tab\'s shared rows (task #23710) ' + JSON.stringify(await texts('#team-panel-goals .ir-row[data-task-id] .ir-mode-title')));
        console.log('New goal through the real route');
        await ev(`window.history.back(); true`);
        await waitFor(`!!document.querySelector('#team-panel-goals .goals-new')`, 'the goals list again', 8000);
        await ev(`document.querySelector('#team-panel-goals .goals-new').click(); true`);
        await waitFor(`!!document.querySelector('dialog.goals-dialog[open]')`, 'the dialog', 3000);
        await ev(`document.getElementById('goal-new-title').value = 'x'.repeat(250); document.querySelector('.goals-dialog button[type=submit]').click(); true`);
        // The title has its own inline error (#23302); the route refusal is a separate alert.
        await waitFor(`[...document.querySelectorAll('.goals-dialog .goals-field-error')].some(e => /was not created: /.test(e.textContent))`, 'the refusal', 6000);
        console.log('   a refusal says:', (await texts('.goals-dialog .goals-field-error')).find(t => /was not created: /.test(t)));
        await ev(`document.getElementById('goal-new-title').value = 'Made in the dialog'; document.getElementById('goal-new-done').value = 'it shows up'; document.querySelector('.goals-dialog button[type=submit]').click(); true`);
        await waitFor(`!document.querySelector('dialog.goals-dialog')`, 'the dialog to close', 6000);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-decision-head').length === 4`, 'the new goal in the All list', 6000);
        assert.ok((await rows()).some(r => r.includes('Made in the dialog')));
        const listed = await api('GET', '/goals');
        assert.ok(listed.json.goals.some(g => g.title === 'Made in the dialog'), 'and the route has it');
        console.log('PASS the Goals view against the real routes');
    } finally { await removeBoards(ev, [board]).catch(() => {}); await client.close(); }
})().catch(err => { console.error(err); process.exit(1); });
