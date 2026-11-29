// The Inbox's Needs you row says how long an agent has waited, from the live row's waiting_since (#7004, #6981): "4m ago" as text in the row (the row library's time words; its hover title is the
// full date, not the only place the wait is said), nothing when waiting_since is null, and the words move on as time passes. Real isolated server, mock agents. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`(() => { window.__m.add('QA Alpha', 'A', 4, { sleeping: false, session_id: 'qa-a-id' }); window.__m.add('FE Alpha', 'B', 4, { sleeping: false, session_id: 'fe-a-id' }); return true; })()`);
        await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 2`, 'two agents', 8000);
        const set = since => ev(`(async () => { const w = ${JSON.stringify(since)};
            window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, waiting_for_input: true, waiting_kind: 'permission', waiting_since: w[s.session_id] === undefined ? null : w[s.session_id] }));
            (await import(${S} + 'inbox_tab.js')).updateInboxTab(); return true; })()`);
        // On the ledger (#22094) each wait is an article.nl-row keyed local:<session id>; how long it has waited is its time at the right, .nl-when (the row library's .ir-time), as "4m ago" (the row library's rowTime, task #22474); no time says nothing
        const rows = () => ev(`[...document.querySelectorAll('.nl-row')].map(r => ({ id: r.dataset.needsKey.replace(/^local:/, ''), waited: r.querySelector('.nl-when').textContent.trim(), title: r.querySelector('.nl-when').title || '', text: r.textContent }))`);
        const ago = m => new Date(Date.now() - m * 60000).toISOString();
        await set({ 'qa-a-id': ago(4) });
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await waitFor(`!document.getElementById('inbox-local').hidden && document.querySelectorAll('.nl-row').length === 2`, 'the Needs you ledger', 8000);
        let r = await rows(); const a = id => r.find(x => x.id === id);
        assert.equal(a('qa-a-id').waited, '4m ago', 'the row says how long, as text');
        assert.ok(a('qa-a-id').title !== a('qa-a-id').waited, 'as text in the row, not only in a hover title (the title is the full date)');
        assert.equal(a('fe-a-id').waited, '', 'a null waiting_since says nothing');
        assert.ok(!/\d+[mhd] ago|\bnow\b/.test(a('fe-a-id').text), 'and no guess');
        console.log('PASS the row says "4m ago" and nothing for null');
        await set({ 'qa-a-id': ago(7), 'fe-a-id': ago(130) });
        await waitFor(`[...document.querySelectorAll('.nl-row')].every(r => r.querySelector('.nl-when').textContent.trim())`, 'both waits drawn', 8000);
        r = await rows();
        assert.equal(a('qa-a-id').waited, '7m ago'); assert.equal(r.find(x => x.id === 'fe-a-id').waited, '2h ago');
        // time passes with no new feed message: the 30-second tick redraws it, and a row the keyboard is on keeps it (UI Accessibility's #7004 review)
        await ev(`document.querySelector('.nl-row[data-needs-key="local:qa-a-id"]').focus(); true`);
        await ev(`window.__realNow = Date.now; Date.now = () => window.__realNow() + 3 * 60000; true`);
        await waitFor(`[...document.querySelectorAll('.nl-row')].some(r => r.querySelector('.nl-when').textContent.trim() === '10m ago')`, 'the wait moves on by itself', 40000);
        assert.equal(await ev(`document.activeElement.classList.contains('nl-row') && document.activeElement.dataset.needsKey`), 'local:qa-a-id', 'focus stays on the row after the redraw');
        console.log('PASS it updates as time passes, and keeps the focused row');
        console.log('PASS Inbox waiting_since');
    } finally { await client.close(); }
})().catch(err => { console.error(err); process.exit(1); });
