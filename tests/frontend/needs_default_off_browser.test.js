// Task #28914 (the Operator): a fresh Needs you has Group by goal and Show tasks OFF; what a person chooses is kept in this browser. 1280 px, isolated dev server, the asks stubbed in the page.
'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await ev(`localStorage.clear(); sessionStorage.clear(); true`);
        const load = async () => { await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings'); await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`); await waitFor(`!!document.querySelector('#needs-group-by')`, 'the Group by toggle', 10000); };
        await load();
        const state = () => ev(`(() => { const g = document.querySelector('#needs-group-by'), t = document.querySelector('#needs-show-tasks'); return { group: g && g.getAttribute('aria-pressed'), tasks: t ? t.getAttribute('aria-pressed') : null, heads: document.querySelectorAll('#group-table-view .nl-group-head').length, mode: localStorage.getItem('coral-inbox-group-mode'), showTasks: localStorage.getItem('coral-inbox-needs-show-tasks') }; })()`);
        let st = await state();
        assert.equal(st.group, 'false', 'a fresh Needs you: Group by goal is off ' + JSON.stringify(st));
        assert.ok(st.tasks === null || st.tasks === 'false', 'a fresh Needs you: Show tasks is off ' + JSON.stringify(st));
        assert.equal(st.heads, 0, 'a fresh Needs you draws no goal heads');
        // a choice made here is kept across a reload
        await ev(`document.querySelector('#needs-group-by').click(); true`);
        await waitFor(`document.querySelector('#needs-group-by').getAttribute('aria-pressed') === 'true'`, 'Group by goal turned on', 5000);
        assert.equal((await state()).mode, 'goal', 'the choice is saved');
        await ev(`sessionStorage.setItem('keep-group-keys', '1'); true`);
        await load();
        assert.equal((await state()).group, 'true', 'a reload keeps Group by goal on');
        console.log('PASS a fresh Needs you has Group by goal and Show tasks off; a choice is kept');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
