// Needs you at 1920 px (#15339, walk 23 M11, L17): the Filters panel's selects are not the panel's whole width (770 px), (the table's own width cap is gone since #18358: needs_full_width_browser); with only Coral's own row (Launch your first team, task #24471) the
// approved list (#22094: section.needs-ledger, its rows article.nl-row in the "Not tied to a goal" group) still fits its panel and nothing scrolls sideways when the last review goes (the old table's Team column is
// gone by design: the list has no columns). Stubbed review rows and a stubbed settings save. 1920 px, mouse.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'caps-' + Date.now().toString(36);
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const T = '#group-table-view';
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` });
        for (const [w, h, mobile] of [[1920, 1080, false]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = (i, tags) => ({ id: hex(i), name: 'plan-' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags, produced_by: 'Plan Writer', review_question: 'Ship plan ' + i + '?' });
                const items = [item(1, ['for review']), item(2, ['for review', 'read']), item(3, ['for review'])]; window.__needsItems = items;
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': items}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin);
                    if ((opts.method || 'GET') === 'GET' && u.pathname === '/api/board/${team}/artifacts') return json({ project: '${team}', artifacts: items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    return original(url, opts); };
                return true; })()`);
            await ev(`(() => { const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify([{ board: '${team}', kind: 'ask', id: 71, asker: 'Lead', text: 'Which port should the test server use for the integration run, and should it be the same one the dashboard is on? Say which, and why.', at: new Date(Date.now() - 300000).toISOString() }]), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`[...document.querySelectorAll('${T} .nl-row.nl-file')].filter(n => n.getClientRects().length).length >= 3 && !!document.querySelector('${T} .nl-row.nl-question button')`, at + 'the review rows and the question', 15000);
            await ev(framesJs(4));
            await ev(`(() => { const st = document.createElement('style'); st.textContent = '*, *::before, *::after { transition: none !important; }'; document.head.append(st); return true; })()`);
            await ev(`(() => { const b = document.querySelector('[aria-controls=inbox-needs-menu]'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`); await ev(framesJs(4));
            await new Promise(r => setTimeout(r, 400)); // sleep-ok: the panel opens
            const sel = await ev(`[...document.querySelectorAll('#inbox-needs-menu select')].map(e => Math.round(e.getBoundingClientRect().width))`);
            await Promise.resolve();
            check(sel.length > 0 && sel.every(x => x <= 420), at + 'the Filters selects are not the width of the panel (walk 23 M11): ' + JSON.stringify(sel) + ' ' + await ev(`JSON.stringify([...document.querySelectorAll('button')].filter(b => /Filter/.test(b.textContent + b.className)).map(b => b.className + '|' + b.textContent.trim().slice(0, 20) + '|' + b.getAttribute('aria-expanded')).concat([...document.querySelectorAll('select')].map(e => e.className + '@' + (e.closest('[class*=menu],[class*=panel]') || {}).className)))`));
            await ev(`(() => { const b = document.querySelector('[aria-controls=inbox-needs-menu]'); if (b && b.getAttribute('aria-expanded') === 'true') b.click(); return true; })()`);
            // only Coral's own row: no review rows, no questions
            await ev(`window.__needsItems.length = 0; (() => { const real = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })) : String(u).includes('/api/settings') && o && o.method === 'PUT' ? Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } })) : real(u, o); })(); true`);
            await ev(`import(${S} + 'state.js').then(m => { m.state.settings = { ...m.state.settings, inbox_first_team: 'on' }; return true; })`);
            await ev(`import((window.__coralStatic || '/static/') + 'welcome_items.js').then(m => { m.holdFirstTeam(true); return true; })`); // Coral's one own row (Launch your first team, task #24471), held due whatever this server has
            await ev(`import(${S} + 'inbox_reviews.js').then(async m => { m.reviewsChangedOnServer(); await m.refreshReviews(true); await import(${S} + 'ask_ignore.js').then(a => a.refreshOperatorAsks(true)); return import(${S} + 'inbox_tab.js'); }).then(m => m.selectInboxTab('needs')).then(() => true)`); await ev(framesJs(6));
            try { await waitFor(`!document.querySelector('${T} .nl-file, ${T} .nl-question') && (() => { const t = [...document.querySelectorAll('${T} .nl-group-toggle')].find(b => b.textContent.trim() === 'Not tied to a goal'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); return [...document.querySelectorAll('${T} .nl-row')].filter(n => n.getClientRects().length).length >= 1; })()`, at + 'the first team row alone, an ordinary row', 15000); } catch (e) { throw new Error(e.message + ' ' + await ev(`JSON.stringify([...document.querySelectorAll('${T} .nl-row, ${T} .nl-group-toggle')].map(r => [r.className, r.dataset.needsKey, r.getClientRects().length, r.textContent.slice(0, 50)]))`)); }
            await waitFor(`(() => { const el = document.querySelector('${T} .needs-ledger'); if (!el) return false; const r = el.getBoundingClientRect(), p = el.parentElement.getBoundingClientRect(); return r.left >= p.left - 1 && r.right <= p.right + 1 && [...el.querySelectorAll('.nl-row')].every(n => { const q = n.getBoundingClientRect(); return q.left >= r.left - 1 && q.right <= r.right + 1 && n.scrollWidth <= n.clientWidth + 1; }); })()`, at + 'the rows fit their panel', 15000);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), at + 'the empty Needs panel and its one row do not scroll sideways');
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('needs_layout_caps_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
