// #16862: chips count the listed rows (the Getting started items are gone, task #24471).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const settingsGuard = await require('./helpers/settings_guard').guardSettings();
    const failures = [], S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(Response.json(b));
                window.fetch = (u, o) => { const path = new URL(String(u), location.href).pathname;
                    if (path === '/api/operator-asks') return json([{ kind: 'ask', board: 'chip-team', id: 41, asker: 'Lead', text: '@Operator Pick a colour', at: new Date().toISOString() }]);
                    if (path === '/api/board/projects') return json([]);
                    if (path === '/api/settings' && o?.method === 'PUT') return json({ ok: true });
                    return original(u, o); };
                T.state.liveSessions = []; T.state.servers = []; T.state.settings = { ...T.state.settings, inbox_welcome: 'off', inbox_welcome_done: 'agent,team' }; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => import(${S} + 'inbox_tab.js')).then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
            await waitFor(`document.querySelector('#group-table-view button[aria-label="Answer the question of Lead"]')`, 'one board ask', 10000);
            // Questions can be used while the initial review count is still loading (#27060).
            // Wait only for the placeholder to clear. The exact total is asserted below.
            await waitFor(`(() => { const total = document.querySelector('#group-table-view .nl-summary>strong')?.textContent; return !!total && total !== 'Loading…'; })()`, 'initial Needs you count at ' + width, 10000);
            const pick = async (label, expected) => {
                const kinds = await ev(`[...document.querySelectorAll('.inbox-kind-control [role=menuitemcheckbox]')].map(b=>b.textContent.trim())`);
                const before = label === 'All' ? await ev(`document.querySelector('.nl-summary>strong').textContent`) : kinds.find(word=>word.startsWith(label+' '));
                if (before !== (label === 'All' ? `${expected} ${expected === 1 ? 'item' : 'items'}` : `${label} ${expected}`)) failures.push(`${width}: expected ${label} ${expected}, got ${before}`);
                await ev(`(()=>{const phone=document.querySelector('.nl-phone-count');const bar=document.querySelector('.needs-ledger-toolbar');if(phone&&bar&&!bar.getClientRects().length)phone.click();const b=[...document.querySelectorAll('.needs-ledger-toolbar .team-tb-pills button')].find(b=>b.textContent.trim()===${JSON.stringify(label==='Question'?'Questions':'All')});if(!b)throw Error('Missing visible quick filter');b.click();return true})()`);
                await ev(framesJs(6));
                const count = await ev(`document.querySelectorAll('#group-table-view :is(.nl-row,tr:not(.dt-group))').length`);
                if (count !== expected) failures.push(`${width}: ${label} lists ${count}, expected ${expected}`);
            };
            await pick('All', 1); await pick('Question', 1); assert.equal((await ev(`[...document.querySelectorAll('.inbox-kind-control [role=menuitemcheckbox]')].map(b=>b.textContent.trim())`)).some(word=>/^Permission 0$/.test(word)), false, '#20203: empty kinds are hidden'); await pick('All', 1);
            assert.equal(await ev(`document.getElementById('nav-tab-hub-inbox-badge').textContent`), '1', 'the badge counts the one unread review');
        }
        // C8: saving the only review removes it from both the All chip and the list.
        const team = 'chip-save-' + Date.now().toString(36), T = '#group-table-view', at = 'Save: ';
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        try {
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = i => ({ id: hex(i), name: 'plan-' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review'], uploader: 'Plan Writer', produced_by: 'Plan Writer', review_question: 'Ship plan ' + i + '?' });
                window.__items = [1, 2, 3].map(item); window.__calls = [];
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': window.__items}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin), method = (opts.method || 'GET').toUpperCase(), m = u.pathname.match(/^\\/api\\/board\\/${team}\\/artifacts(?:\\/([0-9a-f]{64})\\/(review|tags))?$/);
                    if (method !== 'GET' && /^\\/api\\/board\\//.test(u.pathname)) window.__calls.push({ method, path: u.pathname.replace('/api/board/${team}', ''), body: opts.body ? JSON.parse(opts.body) : null });
                    if (!m) return original(url, opts);
                    if (!m[1]) return json({ project: '${team}', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    const it = window.__items.find(a => a.id === m[1]), body = opts.body ? JSON.parse(opts.body) : {};
                    if (m[2] === 'review') {
                        const strip = t => it.tags.filter(x => x !== t);
                        if (body.decision === 'save') { it.tags = it.tags.includes('saved') ? it.tags : it.tags.concat('saved'); return json({ id: it.id, delivered: false, tags: it.tags }); }
                        if (body.decision === 'unsave') { it.tags = strip('saved'); return json({ id: it.id, delivered: false, tags: it.tags }); }
                        it.tags = strip('saved').filter(x => x !== 'for review').concat(body.decision === 'deny' ? 'denied' : 'approved'); return json({ id: it.id, state: body.decision, delivered: true, to: 'Plan Writer' });
                    }
                    return json({ id: it.id, tags: it.tags }); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} :is(.nl-row,tr:not(.dt-group))').length === 3`, at + 'three review rows', 15000);

            await ev(`window.__items = window.__items.slice(0,1); T.state.settings.inbox_welcome='off'; import(${S} + 'inbox_reviews.js').then(m=>m.refreshReviews(true)).then(()=>true)`);
            await waitFor(`document.querySelectorAll('${T} :is(.nl-row,tr:not(.dt-group))').length === 1`, 'one review before Save', 10000);
            await ev(`Promise.all([import(${S}+'artifact_review.js'),import(${S}+'inbox_reviews.js')]).then(([a,m])=>{const r=m.reviewItems().find(x=>x.name==='plan-1.md');return a.saveRow(r.team,r);}).then(()=>true)`);
            await waitFor(`document.querySelectorAll('${T} :is(.nl-row,tr:not(.dt-group))').length === 0`, 'no rows after Save', 10000);
            const empty = await ev(`({line:document.querySelector('#group-table-view .empty-state-line')?.textContent,badge:document.getElementById('nav-tab-hub-inbox-badge').textContent})`);
            assert.equal(empty.line, 'You’re all caught up', 'Save leaves the approved empty Inbox instead of an unexplained denominator');
            assert.equal(empty.badge, '', 'Save clears the unread count with the last listed review');
        } finally { await ev(`fetch('/api/board/${team}',{method:'DELETE'})`).catch(()=>{}); }
        assert.deepEqual(failures, []);
        console.log('inbox_chip_rows_browser: ok');
    } finally { await settingsGuard.restore(); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
