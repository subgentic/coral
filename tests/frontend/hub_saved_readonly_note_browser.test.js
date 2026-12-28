// Task #26099 (coral-hub msg 331820, pin 852d5a5c): through the Hub, Saved said "Read-only." even when the Hub opens its bookmark write routes (account.saved_routes).
// The note now says Read-only only when neither Done nor Remove is open; the search sentence (the first 200 per computer) stays on the Hub either way, and a local Saved is unchanged.
// Local, then the stubbed Hub (helpers/hub_world) with the routes closed, partly open and open, at 1280 and 390. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');
const READ_ONLY = /Read-only\./, SEARCH = /Search filters the first 200 saved messages/;

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const problems = [];
    const S = `(window.__coralStatic || '/static/')`;
    const noteText = () => ev(`document.getElementById('group-table-view')?.textContent || ''`);
    try {
        // local: no Read-only note (unchanged)
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev, 'startup', 'settings');
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_sidebar.js').then(m => m.openInboxGroup('saved'))`);
        await waitFor(`!!document.querySelector('#group-table-view')?.getClientRects().length`, 'local Saved', 8000).catch(() => problems.push('local Saved did not open'));
        const local = await ev(`import(${S} + 'server_base.js').then(m => m.isCloud())`);
        if (local) problems.push('the local page thinks it is the Hub');
        if (READ_ONLY.test(await noteText())) problems.push('local Saved says Read-only');

        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false, inbox: 'native', needs: true, hubFeed: true, hubPages: true });
        for (const [width, height] of [[1280, 900], [390, 844]]) {
            for (const routes of [{}, { done: true }, { done: true, remove: true, save: true }]) {
                const at = `${width} ${JSON.stringify(routes)}`, writable = !!(routes.done || routes.remove);
                await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width === 390 });
                const { identifier } = await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { if (window.__computers) { window.__computers.length = 1; Object.assign(window.__computers[0], {owner:true, coral_version:'2.0.62'}); } const real = window.fetch; window.fetch = (u, o) => new URL(String(u), location.href).pathname === '/api/account' ? Promise.resolve(Response.json({ tasks_native: true, saved_native: true, saved_expand: true, saved_routes: ${JSON.stringify(routes)} })) : real(u, o); })()` });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev, 'startup', 'settings');
                await ev(`window.switchNavTab('hub-inbox'); true`);
                await ev(`import(${S} + 'state.js').then(({ state }) => { state.servers = [{ id: 'm1', label: 'Owner one', owner: true, status: 'online', coral_version: '2.0.62', effective_mode: 'interact' }];
                    const real = window.fetch; window.__writes = [];
                    window.fetch = (u, o = {}) => { const url = new URL(String(u), location.href), m = url.pathname.match(/^\\/api\\/remote\\/([^/]+)(\\/api\\/.*)$/); if (!m) return real(u, o); const path = m[2];
                        if (path === '/api/saved') return Promise.resolve(Response.json({ items: [{ id: 1, kind: 'board', key: '7', ref: 'alpha', team: 'alpha', title: 'Saved line', snippet: 'a saved line', saved_at: '2026-11-08T10:00:00Z', server: 'm1' }], open: 1, done: 0 }));
                        if (/^\\/api\\/saved\\/1$/.test(path) && (o.method === 'PATCH' || o.method === 'DELETE')) { window.__writes.push(o.method); return Promise.resolve(Response.json({ ok: true })); }
                        return real(u, o); }; return true; })`);
                await ev(`import(${S} + 'inbox_sidebar.js').then(m => m.openInboxGroup('saved'))`);
                const drawn = await waitFor(`document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 1 && /${SEARCH.source}/.test(document.getElementById('group-table-view').textContent)`, `${at}: the Saved list and its note`, 10000).then(() => true, () => false);
                const text = await noteText();
                if (!drawn) problems.push(`${at}: the Saved list or its search sentence did not draw: ${JSON.stringify(text.slice(0, 200))}`);
                if (READ_ONLY.test(text) === writable) problems.push(`${at}: the note ${writable ? 'says Read-only though the Hub opens Saved writes' : 'does not say Read-only though every Saved write is closed'}: ${JSON.stringify((text.match(/(Read-only\. )?Search filters[^.]*\./) || [''])[0])}`);
                // a write the Hub opens still goes through, one it closes is not sent
                const res = await ev(`import(${S} + 'saved.js').then(async m => { const it = m.savedView().shown[0]; if (!it) return null; return { done: await m.savedSetDone(it, true), writes: window.__writes.slice() }; })`);
                if (!res || res.done !== (routes.done === true) || JSON.stringify(res.writes) !== JSON.stringify(routes.done ? ['PATCH'] : [])) problems.push(`${at}: Mark done ${JSON.stringify(res)}`);
                await Page.removeScriptToEvaluateOnNewDocument({ identifier });
            }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'Hub Saved Read-only note:\n  ' + problems.join('\n  '));
    console.log('PASS the Hub Saved note says Read-only only when every Saved write is closed; local unchanged; 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
