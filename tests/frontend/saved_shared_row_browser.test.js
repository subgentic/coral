// Saved on the shared Inbox row (goal #347, task #22405; spec v5 sections 12 and 13, the approved mock v4 "Unified Row Grammar"). At 1280: Team, Agent, Status and Time line up on every row,
// a file and a message alike (a message is the chat glyph, its words a quote in the context line, then ⚑ goal); the status is the row's tag (Saved when it has none, a verdict with its mark);
// a star shows at rest only when on and, off, comes into its own 22 px slot on hover; Remove and More take the place of Status and Time on hover, no row moving by a pixel. The All, Files and
// Messages views keep the same columns. At 390: one strip under the lines (★ first when on, the time at its end), no sideways scroll. Light and dark. Fixture from saved_one_list.
const assert = require('node:assert/strict');
const { assertContextNumbers } = require('./helpers/context_numbers');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const M = require('./helpers/inbox_row_measure');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const { Input } = client;
    const shot = require('./helpers/scene_shots')(Page);
    const team = 'savedrow-' + Date.now().toString(36);
    const S = `(window.__coralStatic || '/static/')`, L = '.saved-ledger';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) for (const theme of ['dark', 'light']) {
            const at = `${w} ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = i => ({ id: hex(i), name: 'plan-' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'saved'], uploader: 'Plan Writer', produced_by: 'Plan Writer', review_question: 'Ship plan ' + i + '?', ...(i === 2 ? { starred: true, version_line: 'version 3 of plan-2.md', goal_id: 47, goal_title: 'Faster order imports', review_question: 'Approve this queue design: named presets only, one heavy job a machine, the light ones beside it, and the old runner kept for a week?' } : {}), ...(i === 1 ? { saved_at: new Date(Date.now() - 60000).toISOString() } : {}) }); // plan-1 was saved later though plan-2 is the newer file
                window.__items = [1, 2].map(item).concat({ ...item(3), name: 'release-notes.md', tags: ['approved', 'saved'], review_question: '', saved_at: new Date(Date.now() - 3 * 86400000).toISOString() }, { ...item(4), name: 'schema-change.md', tags: ['denied', 'saved'], review_question: '', saved_at: new Date(Date.now() - 4 * 86400000).toISOString() }); // decided and still saved (#22133): under Done, with its verdict (Approved green, Denied amber) window.__calls = [];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.origin), method = (opts.method || 'GET').toUpperCase(), m = u.pathname.match(/^\\/api\\/board\\/${team}\\/artifacts(?:\\/([0-9a-f]{64})\\/(review|tags))?$/);
                    if (method !== 'GET' && /^\\/api\\/board\\//.test(u.pathname)) window.__calls.push({ method, path: u.pathname.replace('/api/board/${team}', ''), body: opts.body ? JSON.parse(opts.body) : null });
                    if (u.pathname === '/api/saved' && method === 'GET') return json({ open: 2, done: 1, items: [{ id: 13, kind: 'board', ref: 'team-x', key: '7', title: 'Release Bot', snippet: 'v2.1.22 is out. The notes are on the release page.', team: 'team-x', saved_at: new Date(Date.now() - 2 * 86400000).toISOString(), done_at: new Date(Date.now() - 3600000).toISOString() }, { id: 11, kind: 'board', ref: 'team-x', key: '5', title: 'Backend Dev', snippet: 'the retry budget is per request. Each call gets three tries and a jittered back-off, and the limit is read from the team settings so it can be tuned without a release.', team: 'team-x', saved_at: new Date(Date.now() - 30000).toISOString(), goal: { id: 47, title: 'Faster order imports' } }, { id: 12, kind: 'board', ref: 'team-x', key: '6', title: 'Orchestrator', snippet: 'ship it when green', team: 'team-x', saved_at: new Date(Date.now() - 86400000).toISOString() }] });
                    if (u.pathname === '/api/team-artifacts') return new Promise(done => setTimeout(() => done(json((p => (p && p.tag_counts && u.searchParams.get('tag') === 'saved' && 'for review' in p.tag_counts ? { ...p, tag_counts: { ...p.tag_counts, 'for review': p.tag_counts['for review'] + 1 } } : p))(window.__reviewFixturePage(u,location.href,{'${team}':window.__items})))), window.__ntDelay || 0)); // the Inbox also reads the no-team list (#13574): this suite's files are all on its one team
                    if (!m) return original(url, opts);
                    if (!m[1]) return json({ project: '${team}', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    const it = window.__items.find(a => a.id === m[1]), body = opts.body ? JSON.parse(opts.body) : {};
                    if (m[2] === 'review') {
                        if (body.decision === 'ignore') { it.tags = it.tags.filter(x => x !== 'for review').concat('ignored'); return json({ id: it.id, tags: it.tags }); }
                        if (body.decision === 'unignore') { it.tags = it.tags.filter(x => x !== 'ignored').concat('for review'); return json({ id: it.id, tags: it.tags }); }
                        if (body.decision === 'unsave') { it.tags = it.tags.filter(x => x !== 'saved'); return json({ id: it.id, tags: it.tags }); }
                    }
                    return json({ id: it.id, tags: it.tags }); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('saved')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${L} .sl-row.ir-row').length === 4`, at + 'the two files and the two messages on the shared row', 15000);
            await ev(framesJs(3));
            assert.equal(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), true, `${at}no sideways scroll`);
            let rows = await ev(M.readRowsJs(L));
            M.assertRowNames(rows);
            const facts = await ev(`[...document.querySelectorAll('${L} .sl-row')].map(r => ({ msg: r.classList.contains('sl-message'), glyph: r.querySelector('.ir-kind')?.getAttribute('aria-label') || '', status: r.querySelector('.ir-status')?.textContent.trim() || '', quote: /“|"/.test(r.querySelector('.ir-quote-line')?.textContent || ''), starOn: r.querySelector('.ir-star')?.getAttribute('aria-pressed') === 'true', starShown: (() => { const s = r.querySelector('button.ir-star, .ir-star-mark'); return !!s && getComputedStyle(s).visibility !== 'hidden' && s.getClientRects().length > 0; })() }))`);
            assert.ok(facts.filter(f => f.msg).every(f => /message/i.test(f.glyph)), `${at}a message wears the chat glyph: ${JSON.stringify(facts)}`);
            assert.ok(facts.filter(f => !f.msg).every(f => !f.quote), `${at}Saved files omit review-question quotes`);
            assert.ok(facts.every(f => f.status), `${at}every row has its status (Saved when it has no tag): ${JSON.stringify(facts)}`);
            if (!mobile) {
                assert.ok(facts.every(f => f.starShown === f.starOn), `${at}a star shows at rest only when it is on: ${JSON.stringify(facts)}`);
                M.assertLinedUp(rows, at);
                const rel = '.sl-row.sl-file:not(:has(.ir-star[aria-pressed="true"]))', off = `${L} ${rel}`; // an unstarred file: its star appears on hover in its own slot
                M.assertSameHeight(rows, at); // task #22901: the third line is always there
                await M.assertHover({ ev, Input, framesJs, scope: L, sel: rel, rest: rows, at }); // its star stays clickable in its own slot (the helper's hit test)
                assert.ok(await ev(`(() => { const r = document.querySelector('${off}'); const b = [...r.querySelectorAll('.ir-hover button, .ir-more button')].filter(x => x.getClientRects().length).map(x => x.textContent.trim() || x.getAttribute('aria-label')); return b[0] === 'Remove' && b.length >= 2; })()`), `${at}Remove and the row's menu in the zone`);
                await M.assertFocusSwap({ ev, Input, framesJs, scope: L, sel: rel, rest: rows, at });
            } else M.assertPhoneStrip(rows, at);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: 1 }); await ev(`document.activeElement?.blur(); new Promise(r => setTimeout(() => r(true), 400))`); // the hover swap's fade is over before the shot

            await assertContextNumbers(ev, `saved ${w}`, { need: 1 });
            await shot(`saved-shared-row-${w}-${theme}`);
            // All · Files · Messages (mock v4; beside Open/Done, the Orchestrator's option 2 on task #22405): counts of the tab's rows, a filter in the page; the same slots, fewer rows
            assert.deepEqual(await ev(`[...document.querySelectorAll('.saved-kind-switch button')].map(b => b.textContent.trim() + (b.getAttribute('aria-pressed') === 'true' ? '*' : ''))`), ['All 4*', 'Files 2', 'Messages 2'], `${at}the kind switch and its counts`);
            for (const view of ['file', 'message', 'all']) {
                await ev(`document.querySelector('.saved-kind-switch [data-kind="${view}"]').click(); true`);
                if (view === 'all') { await waitFor(`document.querySelectorAll('${L} .sl-row').length === 4`, `${at}all again`, 6000); continue; }
                await waitFor(`[...document.querySelectorAll('${L} .sl-row')].every(r => r.classList.contains('sl-${view}'))`, `${at}${view}s only`, 6000);
                rows = await ev(M.readRowsJs(L));
                if (!mobile) M.assertLinedUp(rows, `${at}${view}s: `); else M.assertPhoneStrip(rows, `${at}${view}s: `);
            }
        }
        console.log('ok saved_shared_row');
    } finally { try { await removeBoards(ev, [team]); } finally { await client.close(); } }
})().catch(e => { console.error(e); process.exit(1); });
