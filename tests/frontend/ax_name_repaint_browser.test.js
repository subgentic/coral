// axName reads a node that the page repaints under it (task #23361): windows-tests failed mailbox_goals on "ax: null" and "Could not find node with given id" because the goals ledger repaints a row (a poll, a review event) between the selector match and the accessibility read. The helper
// must follow the replacement: a node swapped for an identical one while the read is in flight still gives its name, and a selector that matches nothing still gives null.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { axName } = require('./helpers/ax_tree');
const { BASE } = require('./test_base');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, ev, install, PRELOAD } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup');
        await ev(`(() => { document.getElementById('axr-host')?.remove(); const h = document.createElement('div'); h.id = 'axr-host'; h.style.cssText = 'position:fixed;left:0;top:0;z-index:99999'; document.body.append(h);
            const put = () => { const b = document.createElement('button'); b.id = 'axr-btn'; b.setAttribute('aria-label', 'Expand goal 7: Ship the mailbox, Active'); b.textContent = 'x'; h.replaceChildren(b); }; put(); window.__axrTimer = setInterval(put, 1); return true; })()`);
        const seen = [];
        for (let i = 0; i < 60; i++) { try { seen.push(await axName(client, '#axr-btn')); } catch (e) { seen.push({ error: String(e.message || e) }); } }
        const bad = seen.filter(r => !r || !r.name || !r.name.includes('Ship the mailbox') || !r.name.includes('Active'));
        assert.equal(bad.length, 0, `axName follows a node the page replaces: ${bad.length} of ${seen.length} reads lost it, e.g. ${JSON.stringify(bad[0])}`);
        await ev(`clearInterval(window.__axrTimer); document.getElementById('axr-host').remove(); true`);
        assert.equal(await axName(client, '#axr-missing'), null, 'a selector that matches nothing is still null');
        console.log('PASS axName follows a node the page repaints under the read');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
