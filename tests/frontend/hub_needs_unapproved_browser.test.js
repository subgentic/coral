// Task #25971: on a Hub, a computer this hub is not approved on refuses the person-only reads (operator_only). Needs you draws one plain row for it, at desktop and phone width:
// "<computer>: its items are hidden until this hub is approved there. Approve this hub on <computer> to see them." A computer that answers normally has no row.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await setupHubWorld({ client, Page, Emulation, width: w, height: h, mobile, hubFeed: true, inbox: 'native', needs: 'native' });
            await Page.addScriptToEvaluateOnNewDocument({ source: `(() => {
                const real = window.fetch;
                window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname;
                    if (p === '/api/remote/m2/api/operator-asks') return Promise.resolve(new Response(JSON.stringify({ error: 'only the Operator can read what is waiting for them', code: 'operator_only' }), { status: 403, headers: { 'content-type': 'application/json' } }));
                    return real(u, o); };
            })()` });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev, 'startup', 'liveList', 'settings');
            if (mobile) { await ev(`document.getElementById('nav-select').click(); true`); await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, at + 'Inbox in the view dropdown', 8000); await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`); }
            else await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S}+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('.needs-approval-row').length === 1`, at + 'one row for the unapproved computer', 15000);
            const text = await ev(`document.querySelector('.needs-approval-row').textContent`);
            assert.match(text, /^Desktop: its items are hidden until this hub is approved there\. Approve this hub on Desktop to see them\./, at + text);
            assert.equal(await ev(`document.querySelectorAll('.needs-approval-row').length`), 1, at + 'no row for the computers that answered');
            assert.ok(await ev(`document.querySelector('.needs-approval-row').getBoundingClientRect().width > 100`), at + 'the row is on screen');
            console.log(`   ✓ ${at}one row, for Desktop`);
        }
        console.log('PASS a Hub Needs you says when a computer\'s items are hidden until approved');
    } finally { try { client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exitCode = 1; });
