// Task #25682 (the Operator, 12-10: "goal closed as done pops up in my inbox, I want that off by default"): the Needs-you rows "Goal closed as done by <agent>" are the Inbox setting "Goals an agent closed", OFF by default.
// Off: no row and nothing in the count or the badge; the goal itself still says who closed it. On: the row is listed and counted (goal_closed_row_browser has the row's own checks). Real server, a real goal closed as an agent.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'gcs-' + Date.now().toString(36);
    const S = `(window.__coralStatic || '/static/')`;
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const shot = async (name) => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; const fs = require('node:fs'); fs.mkdirSync(d, { recursive: true }); await ev(framesJs(4, 600)); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }; 
    const load = async () => { await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    const openNeeds = () => ev(`localStorage.setItem('coral-inbox-group-mode','none'); window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
    const needsCount = () => ev(`import(${S} + 'inbox_tab.js').then(m => m.inboxCountsNow().needs)`);
    const rows = () => ev(`[...document.querySelectorAll('#group-table-view .nl-title')].map(e => e.textContent.trim()).filter(t => /Goal closed as done by/.test(t))`);
    // the closed-goals read has ended (its request is in the page's timings) and the page has drawn twice since: the negative checks below look at a settled page
    const settled = async () => { await waitFor(`performance.getEntriesByType('resource').some(e => /\\/api\\/goals\\?state=done/.test(e.name) && e.responseEnd > 0)`, 'the closed goals were read', 15000); await ev(framesJs(3)); };
    const set = async v => assert.equal((await api('PUT', '/api/settings', { inbox_goal_closed: v })).status, 200);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await load();
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator', session_name: B })).status < 300);
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: `Closed by the agent ${B}`, outcome: 'o', done_when: 'd' }); assert.equal(g.status, 201);
        const id = g.body.id; assert.equal((await api('POST', `/api/board/${B}/goals/${id}/close`, { subscriber_id: 'orch', state: 'done', reason: 'Code read through' })).status, 200);

        // 1. the default: off. The field says so and the row never comes.
        const saved = (await api('GET', '/api/settings')).body.settings || {};
        assert.ok(saved.inbox_goal_closed === undefined || saved.inbox_goal_closed === '' || saved.inbox_goal_closed === 'false', 'off unless the person turned it on: ' + JSON.stringify(saved.inbox_goal_closed));
        await ev(`(async () => { await window.showSettingsModal(); return true; })()`); // Settings > Inbox has the switch, unchecked
        await waitFor(`!!document.getElementById('settings-inbox-goal-closed')`, 'the Inbox switch', 8000);
        const sw = await ev(`(() => { const e = document.getElementById('settings-inbox-goal-closed'); const row = e.closest('.settings-field, .sv-field, .sv-row, li, div'); return { type: e.type, checked: e.checked, label: /Goals an agent closed/.test(e.getAttribute('aria-label') || '') || /Goals an agent closed/.test((row && row.parentElement ? row.parentElement.textContent : '') || document.getElementById('settings-pane-needs-you').textContent) ? 'Goals an agent closed' : '' }; })()`);
        assert.deepEqual(sw, { type: 'checkbox', checked: false, label: 'Goals an agent closed' }, 'the Settings > Inbox switch, off by default');
        await ev(`import(${S} + 'settings_nav.js').then(m => m.openSettingsGroup('needs-you')).then(() => true)`); await ev(`document.getElementById('settings-inbox-goal-closed').scrollIntoView({ block: 'center' }); true`); await shot('goal-closed-settings-1280');
        await load(); await openNeeds();
        const baseline = await needsCount();
        await settled();
        assert.deepEqual(await rows(), [], 'off: no row');
        assert.equal(await needsCount(), baseline, 'off: nothing counted');
        const closedBy = (await api('GET', `/api/board/${B}/goals/${id}`)).body;
        assert.equal(closedBy.state, 'done'); assert.equal(closedBy.closed_by, 'orch', 'the goal still says who closed it');
        await shot('goal-closed-off-1280');

        // 2. on: listed and counted
        // the person turns it on in Settings > Inbox: tick the real switch (Settings saves each switch as it is changed), and the saved value comes back checked when Settings is opened again
        await ev(`(async () => { await window.showSettingsModal(); return true; })()`);
        await waitFor(`!!document.getElementById('settings-inbox-goal-closed')`, 'the Inbox switch', 8000);
        await ev(`import(${S} + 'settings_nav.js').then(m => m.openSettingsGroup('needs-you')).then(() => true)`);
        await ev(`document.getElementById('settings-inbox-goal-closed').click(); true`);
        await waitFor(`fetch('/api/settings').then(r => r.json()).then(j => String((j.settings || j).inbox_goal_closed).toLowerCase() === 'true')`, 'the switch was saved', 15000);
        await load();
        await ev(`(async () => { await window.showSettingsModal(); return true; })()`);
        await waitFor(`document.getElementById('settings-inbox-goal-closed')?.checked === true`, 'reopened Settings shows the switch on', 8000);
        await ev(`window.hideSettingsModal(); true`);
        await openNeeds();
        await waitFor(`[...document.querySelectorAll('#group-table-view .nl-title')].some(e => /Goal closed as done by orch/.test(e.textContent))`, 'on: the row is there', 15000);
        await waitFor(`import(${S} + 'inbox_tab.js').then(m => m.inboxCountsNow().needs === ${baseline + 1})`, 'on: counted', 15000);
        await shot('goal-closed-on-1280');

        // 3. off again: the row and its count go
        await set('false'); await load(); await openNeeds();
        await settled();
        assert.deepEqual(await rows(), [], 'off again: no row');
        assert.equal(await needsCount(), baseline, 'off again: the count is back');

        // 4. 390: the same
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
        await load(); await openNeeds(); await settled();
        assert.deepEqual(await rows(), [], '390: no row'); await shot('goal-closed-off-390');
        console.log('PASS Goals an agent closed: off by default (no row, nothing counted, the goal still says who), on lists and counts it');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inbox_goal_closed: 'false' }) }).then(() => true)`).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
