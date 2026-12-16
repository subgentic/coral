// The Hub draws Coral's own Needs you table when its boot value says so (#13446, #13450): with `inbox: 'native'` alone Needs you is still the Hub's framed page (an iframe at a constant address); with `needs: 'native'` too the
// folder is Coral's own: no frame, its own search box, its own table. The boot value is the Hub's own page config. The two-computer Hub of helpers/hub_world.js, desktop width.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const open = async () => { await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await waitFor(`typeof window.switchNavTab === 'function' && !!window.__coralReady`, 'the dashboard'); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    const S = `(window.__coralStatic || '/static/')`;
    let needsNow = false, asksStubbed = false;
    try {
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 800, mobile: false, inbox: 'native', needs: () => needsNow, hubPages: true }); // one world; the boot value is read at each load
        for (const needs of [false, true]) {
            needsNow = needs;
            const at = needs ? "needs: 'native': " : "inbox: 'native' alone: ";
            if (needs && !asksStubbed) {
                asksStubbed = true;
                await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const w = window.fetch, ask = (id, text, age) => ({ board: 'team-a', kind: 'ask', id, asker: 'Writer', text, at: new Date(Date.now() - age).toISOString() }); /* the table lists the newest question first: 7 is told newer than 8 by a whole minute, not by whichever millisecond the two calls land on (#15933) */
                    window.__asks = [ask(7, 'May I rename the folder?', 120000), ask(8, 'Which port should the test server use?', 180000)]; window.__closes = []; window.__closeStatus = 200;
                    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href), m = (o.method || 'GET').toUpperCase();
                        if (p.pathname === '/api/remote/m1/api/operator-asks') return Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                        const c = p.pathname.match(/^\\/api\\/remote\\/m1\\/api\\/board\\/team-a\\/asks\\/(\\d+)\\/close$/);
                        if (c && m === 'POST') { window.__closes.push({ id: c[1], body: String(o.body || '') }); if (window.__closeStatus === 200) window.__asks = window.__asks.filter(a => String(a.id) !== c[1]); return Promise.resolve(new Response(JSON.stringify(window.__closeStatus === 200 ? { ok: true } : { error: 'owner_only' }), { status: window.__closeStatus, headers: { 'Content-Type': 'application/json' } })); }
                        return w(u, o); }; })()` });
            }
            await open();
            await ev(`localStorage.removeItem('coral.inbox.tab'); localStorage.setItem('coral-inbox-group-mode','none'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            if (!needs) {
                await waitFor(`!!document.querySelector('#group-table-view iframe')`, at + "Needs you is the Hub's frame", 10000);
                assert.equal(await ev(`document.querySelector('#group-table-view iframe').getAttribute('src')`), '/inbox/hub/needs', at + 'at its constant address');
            } else {
                await waitFor(`document.getElementById('group-table-title') && document.getElementById('group-table-title').textContent === 'Needs you'`, at + "Needs you is Coral's own table", 10000);
                assert.equal(await ev(`!!document.querySelector('#group-table-view iframe')`), false, at + 'no frame');
                assert.equal(await ev(`(() => { const i = document.querySelector('.sidebar-search input'); return !!i && !i.disabled; })()`), true, at + 'its own search box is on');
                // the agents' questions are read by the page itself from each online computer through the Hub (stubbed at page start below), shown as rows; Dismiss posts to the close route the Hub now offers; a refusal is said on the row
                await waitFor(`[...document.querySelectorAll('#group-table-view .nl-row')].some(r => /rename the folder/.test(r.textContent))`, at + "the agents' question is a row of the table (read through the Hub)", 15000);
                const menuDismiss = `[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === 'Dismiss' && b.getClientRects().length)`;
                const dismiss = async re => { const r = `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => ${re}.test(r.textContent))`, h = `[...(${r}).querySelectorAll('.ir-hover button')].find(b => b.textContent.trim() === 'Dismiss')`; // a question row is one row since task #27128: its Dismiss is in the row's hover, or its ⋯ menu when the hover has no room beside Answer
                    if (await ev(`!!${h}`)) return ev(`${h}.click(); true`);
                    await ev(`(${r}).querySelector('.ir-more').click(); true`); await waitFor(`!!${menuDismiss}`, 'Dismiss in the row\'s ⋯ menu', 4000); await ev(`${menuDismiss}.click(); true`); };
                await dismiss('/rename the folder/');
                await waitFor(`window.__closes.length === 1`, at + 'Dismiss posts to the close route', 10000);
                const sent = await ev(`window.__closes[0]`);
                assert.equal(sent.id, '7', at + 'the first question was closed');
                assert.deepEqual(JSON.parse(sent.body), { note: 'Dismissed by the operator' }, at + 'with the fixed note');
                await ev(`window.__closeStatus = 403; true`); // the page read the list again itself after the first close
                await waitFor(`[...document.querySelectorAll('#group-table-view .nl-row')].some(r => /test server/.test(r.textContent))`, at + 'the second question', 10000);
                await dismiss('/test server/');
                await waitFor(`/Only the account that computer is linked to can do this/.test(document.querySelector('#group-table-view .inbox-review-error')?.textContent || '')`, at + 'a refused close is said on the row, in plain words (task #26010)', 10000);
                assert.equal(await ev(`/owner_only/.test(document.querySelector('#group-table-view .inbox-review-error')?.textContent || '')`), false, at + 'the code itself is not shown (task #26010)');
            }
            console.log(`   ok ${at}`);
        }
        console.log("PASS Needs you is the Hub's frame until the Hub's boot value moves it to Coral's own table");
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
