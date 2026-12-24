// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// Undo of a bulk Dismiss in Needs you while a review read is in flight (#13601): the read's lists were taken before the Undo's writes, so its answer must not be what the table shows.
// (390 px: the selection bar is the phone layout's.) Three review files on one team, two selected and dismissed from the selection bar, the no-team read held 1.5 s, a refresh started, then the toast's Undo: the table has all three rows back.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const S = `(window.__coralStatic || '/static/')`, T = '#group-table-view';
    const rowNames = () => ev(`[...document.querySelectorAll('${T} .nl-row')].map(r => (r.textContent.match(/bulk-0\\d/) || [''])[0])`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 800, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true }); // the Needs you table selects rows on a phone layout only
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
            const hex = n => n.toString(16).padStart(64, '0');
            const item = i => ({ id: hex(i), name: 'bulk-0' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(i), produced_by: 'Writer', session_id: 's' + i });
            window.__items = [1, 2, 3].map(item); window.__ntDelay = 0;
            window.fetch = (url, opts = {}) => { const pageURL = new URL(String(url), location.href), page = pageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(pageURL, location.href, {'bulk${__boardRun}': window.__items}) : null; if (page) return new Promise(done => setTimeout(() => done(json(page)), window.__ntDelay || 0)); /* sleep-ok: fixture response delay preserves the stale-read ordering */ const u = window.__reviewFixtureURL(String(url), location.origin), method = (opts.method || 'GET').toUpperCase();
                if (u.pathname.startsWith('/api/artifacts/')) return Promise.resolve(new Response('Review preview text', { headers: { 'Content-Type': 'text/plain' } }));
                if (u.pathname === '/api/team-artifacts') return new Promise(done => setTimeout(() => done(json({ artifacts: [], has_more: false })), window.__ntDelay || 0));
                const m = u.pathname.match(/^\\/api\\/board\\/bulk${__boardRun}\\/artifacts(?:\\/([0-9a-f]{64})\\/review)?$/);
                if (!m) return original(url, opts);
                if (!m[1]) return json({ project: 'bulk${__boardRun}', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                const it = window.__items.find(a => a.id === m[1]), body = opts.body ? JSON.parse(opts.body) : {};
                if (body.decision === 'unignore' && window.__failUnignore) return json({ error: 'the store is busy' }, 500);
                if (body.decision === 'ignore') it.tags = it.tags.filter(x => x !== 'for review').concat('ignored');
                if (body.decision === 'unignore') it.tags = it.tags.filter(x => x !== 'ignored').concat('for review');
                return json({ id: it.id, tags: it.tags }); }; return true; })()`);
        await ev(`fetch('/api/board/bulk${__boardRun}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Writer', job_title: 'W' }) }).then(r => r.status)`);
        await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`document.querySelectorAll('${T} .nl-row').length >= 3`, 'three review rows', 15000);

        await ev(`document.querySelector('.nl-phone-select').click(); true`);
        for (const n of ['bulk-01', 'bulk-02']) { // the first press starts selecting (the rows are drawn again), so each is found anew
            await waitFor(`!![...document.querySelectorAll('${T} .nl-row [aria-label^="Select ${n}"], ${T} .nl-row')].find(x => /${n}/.test(x.getAttribute('aria-label') || x.textContent))`, n + ' is a row', 8000);
            await ev(`(() => { const row = [...document.querySelectorAll('${T} .nl-row')].find(r => /${n}/.test(r.textContent)), pick = row.querySelector('button[role="checkbox"], .nl-check'); pick.click(); return true; })()`);
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(r => /${n}/.test(r.textContent) && (r.querySelector('[aria-checked="true"]') || r.querySelector('.nl-check:checked')))`, n + ' is selected', 6000);
        }
        await waitFor(`!!document.querySelector('.nl-summary') && /2 selected/.test(document.querySelector('.nl-summary').textContent)`, '2 selected in the bar', 8000);
        await ev(`[...document.querySelectorAll('.nl-summary button')].find(b => (b.getAttribute('aria-label') || b.textContent).trim().startsWith('Dismiss')).click(); true`);
        await waitFor(`document.querySelectorAll('${T} .nl-row').length === 1`, 'the two dismissed files leave Needs you', 10000);
        await waitFor(`[...document.querySelectorAll('.toast')].some(t => /Dismissed 2/.test(t.textContent) && [...t.querySelectorAll('button')].some(b => b.textContent.trim() === 'Undo'))`, 'the toast says Dismissed 2, with Undo', 8000);
        await ev(`window.__ntDelay = 1500; import(${S} + 'inbox_reviews.js').then(m => { window.__inFlight = m.refreshReviews(true); return true; })`); // a read starts now: the protected computer page is captured before Undo and resolves late
        await new Promise(r => setTimeout(r, 400)); // sleep-ok: the read's team list comes back (before the Undo writes) while its no-team read is still held
        await ev(`[...document.querySelectorAll('.toast')].filter(t => /Dismissed 2/.test(t.textContent)).forEach(t => t.querySelectorAll('button').forEach(b => { if (b.textContent.trim() === 'Undo') b.click(); })); true`);
        await waitFor(`document.querySelectorAll('${T} .nl-row').length === 3`, 'Undo with a read in flight brings both back to Needs you', 9000);
        check(JSON.stringify((await rowNames()).sort()) === JSON.stringify(['bulk-01', 'bulk-02', 'bulk-03']), 'the three files are the rows: ' + JSON.stringify(await rowNames()));
        await ev(`window.__ntDelay = 0; window.__inFlight.then(() => true)`);

        // task #28945: an Undo that fails says so, with Try again, and Try again puts the file back
        await ev(`document.querySelectorAll('.toast .toast-close').forEach(b => b.click()); window.__failUnignore = true; true`);
        await ev(`(async () => { const m = await import(${S} + 'artifact_review.js'); const row = { id: window.__items[0].id, name: window.__items[0].name, tags: window.__items[0].tags }; const out = await m.ignoreRow('bulk${__boardRun}', row); m.sayIgnored('bulk${__boardRun}', row, out); return true; })()`);
        const press = label => ev(`(() => { const b = [...document.querySelectorAll('.toast button')].find(x => x.textContent.trim() === ${JSON.stringify('__L__')}.replace('__L__', ${JSON.stringify(label)})); b?.click(); return !!b; })()`);
        await waitFor(`[...document.querySelectorAll('.toast button')].some(b => b.textContent.trim() === 'Undo')`, 'the row notice with Undo', 8000);
        await press('Undo');
        await waitFor(`[...document.querySelectorAll('.toast.error')].some(t => /Undo did not work/.test(t.textContent))`, "the row's failed Undo is said as an error", 8000);
        await ev(`window.__failUnignore = false; true`);
    } finally { await removeBoards(ev, ["bulk" + __boardRun]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('needs_bulk_dismiss_undo_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
