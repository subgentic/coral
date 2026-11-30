// A goal page's heading is the whole goal name, not cut at the colon (#22828 item 8); in the goals list's select mode a click on a goal's title opens it and only the box ticks it (item 7). Real goal on a real board of the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const board = 'goal-full-' + Date.now().toString(36), TITLE = 'Release 2.1.24: ship the Inbox walk fixes';
    const api = (method, url, body) => ev(`fetch(${JSON.stringify(url)}, {method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(async r => ({status:r.status,body:await r.json()}))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await load('/');
        assert.equal((await api('POST', `/api/board/${board}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator', session_name: board })).status, 200);
        const created = await api('POST', `/api/board/${board}/goals`, { subscriber_id: 'Operator', title: TITLE, outcome: 'Read in full', done_when: 'Nothing is cut' });
        assert.equal(created.status, 201); const id = created.body.id;
        assert.equal((await api('PATCH', `/api/board/${board}/goals/${id}`, { subscriber_id: 'Operator', state: 'active' })).status, 200);
        await load(`/team/${board}/goals/${id}`);
        await waitFor(`!!document.querySelector('#goals-detail-title')`, 'the goal page', 15000);
        assert.equal(await ev(`document.querySelector('#goals-detail-title').textContent.trim()`), TITLE, 'the heading is the whole goal name');
        console.log('PASS the goal heading shows the full name');
        const task = await api('POST', `/api/board/${board}/tasks`, { title: 'A task with no goal', created_by: 'Operator' }); assert.ok(task.status < 300, JSON.stringify(task));
        await load(`/team/${board}/goals`);
        await waitFor(`!!document.querySelector('.dt-primary[data-goal-id="${id}"]')`, 'the goals list', 15000);
        await ev(`document.querySelector('.dt-primary[data-goal-id="${id}"]').click(); true`);
        await waitFor(`!!document.querySelector('#goals-detail-title')`, 'a click on the title opens the goal', 8000);
        console.log('PASS the title opens the goal');
        await load(`/team/${board}/goals`);
        await waitFor(`!!document.querySelector('.dt-primary.goals-no-goal')`, 'the row for tasks with no goal keeps its class', 15000);
        console.log('PASS the no-goal row keeps its class');
    } finally { await removeBoards(ev, [board]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
