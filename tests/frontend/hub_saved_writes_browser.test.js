// coral-hub #259026 (#20437): through the Hub, Saved messages get Done and Remove (and Save on a message) only for the bookmark write routes the Hub reports open (account.saved_routes: { save, done, remove }); a route it does not report is not offered and not sent. The computer stays the authority (owner-only there). Open, partly open and closed. The stubbed Hub (helpers/hub_world). Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    try {
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false, inbox: 'native', needs: true, hubFeed: true, hubPages: true });
        const S = `(window.__coralStatic || '/static/')`;
        for (const routes of [{}, { done: true }, { done: true, remove: true, save: true }]) {
            const { identifier } = await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { if (window.__computers) { window.__computers.length = 1; Object.assign(window.__computers[0], {owner:true, coral_version:'2.0.62'}); } const real = window.fetch; window.fetch = (u, o) => new URL(String(u), location.href).pathname === '/api/account' ? Promise.resolve(Response.json({ tasks_native: true, saved_native: true, saved_expand: true, saved_routes: ${JSON.stringify(routes)} })) : real(u, o); })()` });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
            await coralReady(ev, 'startup', 'settings');
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'state.js').then(({ state }) => { state.servers = [{ id: 'm1', label: 'Owner one', owner: true, status: 'online', coral_version: '2.0.62', effective_mode: 'interact' }];
                const real = window.fetch; window.__writes = [];
                window.fetch = (u, o = {}) => { const url = new URL(String(u), location.href), m = url.pathname.match(/^\\/api\\/remote\\/([^/]+)(\\/api\\/.*)$/); if (!m) return real(u, o); const [, server, path] = m;
                    if (path === '/api/saved') return Promise.resolve(Response.json({ items: [{ id: 1, kind: 'board', key: '7', ref: 'alpha', team: 'alpha', title: 'Saved ' + server, snippet: 'a saved line', saved_at: '2026-11-08T10:00:00Z', server: 'm1' }], open: 1, done: 0 }));
                    if (/^\\/api\\/saved\\/1$/.test(path) && (o.method === 'PATCH' || o.method === 'DELETE')) { window.__writes.push(o.method); return Promise.resolve(Response.json({ ok: true })); }
                    return real(u, o); }; return true; })`);
            await ev(`import(${S} + 'inbox_sidebar.js').then(m => m.openInboxGroup('saved'))`);
            await waitFor(`import(${S} + 'saved.js').then(m => m.savedView().shown.length === 1)`, 'the saved message loads');
            await waitFor(`document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 1`, 'the Saved list draws its row (#22108)');
            const tag = JSON.stringify(routes);
            // Saved draws its list again when its review-file read for the computer comes back (the row is replaced, task #23116): a ⋯ clicked before that opens on a row that is gone. Wait for both review reads to settle and the same row on two looks
            await ev(`(window.__slRow = null, true)`);
            await waitFor(`import(${S} + 'inbox_reviews.js').then(m => { const settled = [...m.reviewPages(), ...m.savedReviewPages()].every(p => p.ownerOnly || p.error || (p.loaded && !p.loading)), row = document.querySelector('#group-table-view .saved-ledger .sl-row'), same = settled && !!row && row === window.__slRow; window.__slRow = settled ? row : null; return same; })`, 'the Saved list is drawn after its review-file read (task #23116)');
            const open = await ev(`import(${S} + 'saved_routes.js').then(m => ({ save: m.savedRouteOpen('save'), done: m.savedRouteOpen('done'), remove: m.savedRouteOpen('remove') }))`);
            assert.deepEqual(open, { save: routes.save === true, done: routes.done === true, remove: routes.remove === true }, 'each route is open only when the Hub says so ' + tag);
            // the shared row (task #22405) builds the row's ⋯ menu when it opens: open it and read its items (a row with nothing in it has no ⋯)
            const menuDone = await ev(`(async () => { const m = document.querySelector('#group-table-view .sl-row .ir-more'); if (!m || !m.getClientRects().length) return { more: false, done: false }; m.click(); for (let i = 0; i < 40 && ![...document.querySelectorAll('[role=menuitem]')].some(b => b.getClientRects().length); i++) await new Promise(r => setTimeout(r, 50)); // the menu's code loads on the first open: wait for its items (2 s at most), not a fixed 50 ms (task #22583)
                const items = [...document.querySelectorAll('[role=menuitem]')].filter(b => b.getClientRects().length).map(b => b.textContent.trim()); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return { more: true, items, done: items.some(t => /^(Mark done|Reopen)$/.test(t)) }; })()`);
            assert.equal(menuDone.done, routes.done === true, 'Mark done (in the row\u2019s More, the Saved mock #22108) shows only when its route is open ' + tag + ' ' + JSON.stringify(menuDone));
            assert.equal(await ev(`!![...document.querySelectorAll('#group-table-view .sl-row button')].find(b => /^Remove: /.test(b.getAttribute('aria-label') || '') && b.title === 'Remove from Saved')`), routes.remove === true, // the shared row's hover Remove (mock v4), its title Remove from Saved
                'the row\u2019s Remove from Saved shows only when its route is open ' + tag);
            await ev(`(() => { const root = document.getElementById('live-history-messages') || document.getElementById('mb-messages'); const b = document.createElement('button'); b.className = 'chat-save-btn'; b.id = 'probe-save'; root.append(b); return true; })()`);
            await waitFor(`document.getElementById('probe-save').hidden === ${routes.save === true ? 'false' : 'true'}`, 'the Save button follows the Hub\u2019s save route ' + tag, 8000);
            const res = await ev(`import(${S} + 'saved.js').then(async m => { const it = m.savedView().shown[0]; return { done: await m.savedSetDone(it, true), remove: await m.savedRemove(it), writes: window.__writes.slice() }; })`);
            assert.equal(res.done, routes.done === true, 'Done goes through only when its route is open ' + tag);
            assert.equal(res.remove, routes.remove === true, 'Remove goes through only when its route is open ' + tag);
            assert.deepEqual(res.writes, [...(routes.done ? ['PATCH'] : []), ...(routes.remove ? ['DELETE'] : [])], 'no write is sent for a closed route ' + tag);
            await Page.removeScriptToEvaluateOnNewDocument({ identifier });
        }
        console.log('PASS hub saved writes');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
