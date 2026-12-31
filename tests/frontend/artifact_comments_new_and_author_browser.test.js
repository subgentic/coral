// #30207: Artifact comments 'N new since your last visit' divider (bounded LRU persistence),
// quick author filter inside .ac-filters, and 320px phone header/layout compatibility (#30183).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady } = require('./helpers/wait');

const HEX_MULTI = 'a'.repeat(64);
const HEX_SINGLE = 'b'.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const click = sel => ev(`document.querySelector(${JSON.stringify(sel)}).click(); true`);
    const ids = () => ev(`[...document.querySelectorAll('.ac-panel .ac-card')].map(n => Number(n.dataset.id))`);
    const listOrder = () => ev(`[...document.querySelectorAll('.ac-panel .ac-list > li')].map(n => n.classList.contains('ac-new-divider') ? 'DIVIDER:' + n.querySelector('.ac-new-pill').textContent.trim() : 'CARD:' + n.dataset.id + (n.classList.contains('ac-card-new') ? ':new' : ''))`);

    const setupMock = () => ev(`(() => {
        const real = window.fetch;
        const agoIso = min => new Date(Date.now() - min * 60000).toISOString();
        window.__rowsByHex = {
            '${HEX_SINGLE}': [
                { id: 101, parent_id: null, anchor: { whole: true }, body: 'Only one author here', author: { kind: 'owner', issuer: 'local', subject: 'Operator', name: 'Operator' }, created_at: agoIso(40), can: { reply: true } },
            ],
            '${HEX_MULTI}': [
                { id: 1, parent_id: null, anchor: { whole: true }, body: 'Old root by Operator', author: { kind: 'owner', issuer: 'local', subject: 'Operator', name: 'Operator' }, created_at: agoIso(90), can: { reply: true } },
                { id: 2, parent_id: null, anchor: { whole: true }, body: 'Quiet thread by Operator', author: { kind: 'owner', issuer: 'local', subject: 'Operator', name: 'Operator' }, created_at: agoIso(60), can: { reply: true } },
                { id: 3, parent_id: null, anchor: { whole: true }, body: 'New thread by Alice', author: { kind: 'agent', issuer: 'local', subject: 'alice', name: 'Alice' }, created_at: agoIso(5), can: { reply: true } },
                { id: 4, parent_id: null, anchor: { whole: true }, body: 'Resolved note by Charlie', author: { kind: 'agent', issuer: 'local', subject: 'charlie', name: 'Charlie' }, created_at: agoIso(120), resolved_at: agoIso(110), can: { reply: true } },
                { id: 5, parent_id: 1, anchor: { whole: true }, body: 'Fresh reply by Bob', author: { kind: 'agent', issuer: 'local', subject: 'bob', name: 'Bob' }, created_at: agoIso(2), can: { reply: true } },
            ],
        };
        window.__nextId = 50;
        window.fetch = async (url, o) => {
            const s = String(url);
            const hex = s.includes('/api/artifacts/${HEX_MULTI}') ? '${HEX_MULTI}' : s.includes('/api/artifacts/${HEX_SINGLE}') ? '${HEX_SINGLE}' : null;
            if (!hex) return real(url, o);
            if (s.includes('/review-drafts')) return Response.json(window.__draftMode ? { drafts_supported: true, drafts: [], count: 0, revision: 1, can_write: true, can_send: true, targets: [{ agent: 'Frontend Dev' }] } : { drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
            if (s.includes('/comments')) {
                if ((o?.method || 'GET').toUpperCase() === 'POST') {
                    const req = JSON.parse(o.body || '{}');
                    const row = {
                        id: ++window.__nextId,
                        parent_id: req.parent_id ?? null,
                        anchor: req.anchor || { whole: true },
                        body: req.body || '',
                        author: { kind: 'owner', issuer: 'local', subject: 'Operator', name: 'Operator' },
                        created_at: new Date(Date.now() + 2000).toISOString(),
                        mine: true,
                        can: { reply: true, edit: true, delete: true },
                    };
                    window.__rowsByHex[hex].push(row);
                    return Response.json(row, { status: 201 });
                }
                return Response.json({ comments: window.__rowsByHex[hex], you: { kind: 'owner', can_comment: true } });
            }
            if (s.includes('/versions')) return Response.json([]);
            return new Response('# Example doc\\n\\nBody text for comments.', { headers: { 'Content-Type': 'text/markdown' } });
        };
        return true;
    })()`);

    const openDoc = async (hex) => {
        await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(m => m.openArtifactViewer(${JSON.stringify(hex)}, { filename: 'notes.md', mediaType: 'text/markdown' })).then(() => true)`);
        await waitFor(`document.querySelector('.ac-toggle:not([hidden])') != null`, 'comments toggle visible');
        if (await ev(`document.querySelector('.ac-toggle').getAttribute('aria-expanded') !== 'true'`)) await click('.ac-toggle');
        await waitFor(`document.querySelector('.ac-panel.ac-sheet-open .ac-card') != null`, 'comments panel open');
    };

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + '\n;window.__coralCommentsPollMs=60000;' });

        // ── 1. Desktop (1280x850): LRU cap, first visit vs returning visit, sort orders, Mark read, author filter ──
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await setupMock();

        // Seed 200 older entries in localStorage to verify bounded LRU eviction (cap 200)
        await ev(`(() => {
            const seed = {};
            const base = Date.now() - 86400000;
            for (let i = 0; i < 200; i++) seed['["","","seed-' + i + '"]'] = base + i;
            localStorage.setItem('coral-artifact-comments-viewed', JSON.stringify(seed));
            return true;
        })()`);

        // Single-author artifact: no author filter, no 'new' divider on first visit, LRU stays bounded at 200
        await openDoc(HEX_SINGLE);
        assert.equal(await ev(`document.querySelector('.ac-panel .ac-author-filter')`), null, 'single-author artifact hides author filter');
        assert.equal(await ev(`document.querySelector('.ac-panel .ac-new-divider')`), null, 'first visit shows no new divider');
        const lruAfterSingle = await ev(`(() => { const m = JSON.parse(localStorage.getItem('coral-artifact-comments-viewed') || '{}'); const ks = Object.keys(m); return { len: ks.length, hasOldest: '["","","seed-0"]' in m, hasNext: '["","","seed-1"]' in m, hasSingle: ks.some(k => k.includes('${HEX_SINGLE}')) }; })()`);
        assert.equal(lruAfterSingle.len, 200, 'viewed map stays capped at 200 entries');
        assert.equal(lruAfterSingle.hasOldest, false, 'LRU evicted oldest entry seed-0');
        assert.equal(lruAfterSingle.hasNext, true, 'LRU kept seed-1');
        assert.equal(lruAfterSingle.hasSingle, true, 'single artifact recorded in viewed map');

        // First visit to multi-author artifact: no divider yet, records last_viewed_at
        await openDoc(HEX_MULTI);
        await waitFor(`document.querySelectorAll('.ac-panel .ac-card').length === 3`, 'three open threads on multi');
        assert.equal(await ev(`document.querySelector('.ac-panel .ac-new-divider')`), null, 'first visit to multi shows no new divider');

        // Close viewer, backdate HEX_MULTI last_viewed_at to 30 min ago (so thread 3 @ -5m and reply 5 @ -2m are new; thread 2 @ -60m is old)
        await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(() => { document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); return true; })`);
        await waitFor(`document.getElementById('artifact-viewer')?.hidden === true`, 'viewer closed');
        await ev(`(() => {
            const m = JSON.parse(localStorage.getItem('coral-artifact-comments-viewed') || '{}');
            const key = Object.keys(m).find(k => k.includes('${HEX_MULTI}'));
            m[key] = Date.now() - 30 * 60000;
            localStorage.setItem('coral-artifact-comments-viewed', JSON.stringify(m));
            return key;
        })()`);

        // Returning visit: sees '2 new since your last visit' cleanly in both Newest-first and Oldest-first
        await openDoc(HEX_MULTI);
        await waitFor(`document.querySelector('.ac-panel .ac-new-divider') != null`, 'returning visit divider rendered');
        assert.deepEqual(await listOrder(), [
            'CARD:1:new',
            'CARD:3:new',
            'DIVIDER:2 new since your last visit',
            'CARD:2',
        ], 'Newest-first places divider between new threads (1, 3) and older thread (2)');

        await click('.ac-oldest');
        assert.deepEqual(await listOrder(), [
            'CARD:2',
            'DIVIDER:2 new since your last visit',
            'CARD:3:new',
            'CARD:1:new',
        ], 'Oldest-first places divider between older thread (2) and new threads (3, 1)');
        await click('.ac-newest');

        // Author filter inside .ac-filters
        const authorOpts = await ev(`[...document.querySelectorAll('.ac-panel .ac-filters .ac-author-filter option')].map(o => ({ value: o.value, text: o.textContent.trim() }))`);
        assert.deepEqual(authorOpts.map(o => o.text), ['All authors', 'Alice', 'Bob', 'Charlie', 'Operator'], 'sorted authors inside .ac-filters dropdown');

        const pickAuthor = async (label) => {
            await ev(`(() => {
                const sel = document.querySelector('.ac-panel .ac-author-filter');
                const opt = [...sel.options].find(o => o.textContent.trim() === ${JSON.stringify(label)});
                sel.value = opt.value;
                sel.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            })()`);
        };

        await pickAuthor('Alice');
        assert.deepEqual(await ids(), [3], 'filtering by Alice shows only Alice thread');
        assert.equal(await ev(`document.querySelector('.ac-new-pill')?.textContent?.trim()`), '1 new since your last visit', 'divider count matches filtered visible comments');

        await pickAuthor('Bob');
        assert.deepEqual(await ids(), [1], 'filtering by Bob includes thread where Bob replied');

        await pickAuthor('Charlie');
        assert.deepEqual(await ids(), [], 'filtering by Charlie with Show resolved off shows 0 open threads');
        assert.match(await ev(`document.querySelector('.ac-panel .empty-state')?.textContent || ''`), /No open comments by Charlie/, 'author-specific empty state');
        await click('.ac-showresolved');
        assert.deepEqual(await ids(), [4], 'Show resolved reveals Charlie resolved thread');
        await click('.ac-showresolved');

        await pickAuthor('All authors');
        assert.deepEqual(await ids(), [1, 3, 2], 'All authors restores all 3 open threads');

        // Mark read dismisses divider immediately and persists so reopening shows 0 new
        await click('.ac-new-dismiss');
        assert.equal(await ev(`document.querySelector('.ac-panel .ac-new-divider')`), null, 'Mark read clears divider immediately');
        assert.equal(await ev(`document.querySelectorAll('.ac-panel .ac-card-new').length`), 0, 'Mark read clears new card highlight');

        // #30500 (C1): posting your own inline reply or whole-doc comment after Mark read must NOT re-trigger '1 new since your last visit'
        await click('.ac-card[data-id="1"] .ac-replybox');
        await waitFor(`document.querySelector('.ac-card[data-id="1"] .ac-composer .ac-input') != null`, 'inline reply composer visible');
        await ev(`(() => { const ta = document.querySelector('.ac-card[data-id="1"] .ac-composer .ac-input'); ta.value = 'Own reply after mark read'; ta.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.ac-card[data-id="1"] .ac-composer .ac-send').click(); return true; })()`);
        await waitFor(`document.querySelector('.ac-panel')?.textContent?.includes('Own reply after mark read')`, 'own reply rendered');
        assert.equal(await ev(`document.querySelector('.ac-panel .ac-new-divider')`), null, 'posting own inline reply must not bring back new divider');
        assert.equal(await ev(`document.querySelectorAll('.ac-panel .ac-card-new').length`), 0, 'posting own inline reply must not mark thread as new');

        await click('.ac-whole');
        await waitFor(`document.querySelector('.ac-panel > .ac-composer .ac-input') != null`, 'whole-doc composer visible');
        await ev(`(() => { const ta = document.querySelector('.ac-panel > .ac-composer .ac-input'); ta.value = 'Own comment after mark read'; ta.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.ac-panel > .ac-composer .ac-send').click(); return true; })()`);
        await waitFor(`document.querySelector('.ac-panel')?.textContent?.includes('Own comment after mark read')`, 'own comment rendered');
        assert.equal(await ev(`document.querySelector('.ac-panel .ac-new-divider')`), null, 'posting own comment must not bring back new divider');
        assert.equal(await ev(`document.querySelectorAll('.ac-panel .ac-card-new').length`), 0, 'posting own comment must not mark card as new');

        await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
        await waitFor(`document.getElementById('artifact-viewer')?.hidden === true`, 'viewer closed after mark read and own posts');
        await openDoc(HEX_MULTI);
        assert.equal(await ev(`document.querySelector('.ac-panel .ac-new-divider')`), null, 'reopening after Mark read and own posts shows no divider');

        // ── 2. Phone 320x568 (touch, dark + light): returning visit + multi-author + Show resolved + keyboard-open ──
        await Emulation.setDeviceMetricsOverride({ width: 320, height: 568, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await setupMock();

        // Backdate last_viewed_at so the divider is visible alongside sort + Show resolved + author filter at 320px
        await ev(`(() => {
            const m = JSON.parse(localStorage.getItem('coral-artifact-comments-viewed') || '{}');
            const key = Object.keys(m).find(k => k.includes('${HEX_MULTI}')) || '["local","","${HEX_MULTI}"]';
            m[key] = Date.now() - 30 * 60000;
            localStorage.setItem('coral-artifact-comments-viewed', JSON.stringify(m));
            return true;
        })()`);

        await openDoc(HEX_MULTI);
        await waitFor(`document.querySelector('.ac-panel .ac-new-divider') != null && document.querySelector('.ac-panel .ac-author-filter') != null`, '320px phone shows divider and author filter');

        for (const theme of ['dark', 'light']) {
            const layout = await ev(`(() => {
                document.documentElement.dataset.theme = ${JSON.stringify(theme)};
                const panel = document.querySelector('#artifact-viewer .ac-panel');
                const title = panel.querySelector('.ac-title').getBoundingClientRect();
                const close = panel.querySelector('.ac-sheet-close').getBoundingClientRect();
                const sort = panel.querySelector('.ac-sort').getBoundingClientRect();
                const resolved = panel.querySelector('.ac-showresolved').getBoundingClientRect();
                const author = panel.querySelector('.ac-author-filter').getBoundingClientRect();
                const divider = panel.querySelector('.ac-new-divider').getBoundingClientRect();
                const dismiss = panel.querySelector('.ac-new-dismiss').getBoundingClientRect();
                const noOverflow = [panel, ...panel.querySelectorAll('.ac-sort button, .ac-showresolved, .ac-author-filter, .ac-new-divider, .ac-new-pill')].every(n => n.scrollWidth <= n.clientWidth + 1);
                return {
                    sameRow: Math.abs((title.top + title.height / 2) - (close.top + close.height / 2)) < 12,
                    sortBelowTitle: sort.top >= title.bottom - 2,
                    sortAndResolvedTogether: sort.right <= resolved.left && sort.bottom > resolved.top && resolved.bottom > sort.top,
                    authorBelowSort: author.top >= sort.bottom - 2,
                    authorTouchH: Math.round(author.height),
                    dismissTouchH: Math.round(dismiss.height),
                    dividerVisible: divider.width > 0 && divider.height > 0,
                    noOverflow,
                    docFits: document.documentElement.scrollWidth <= window.innerWidth + 1,
                };
            })()`);
            assert.ok(layout.sameRow, `320px ${theme}: Close stays beside Comments: ${JSON.stringify(layout)}`);
            assert.ok(layout.sortBelowTitle && layout.sortAndResolvedTogether, `320px ${theme}: sort and Show resolved fit side by side below Comments (#30183): ${JSON.stringify(layout)}`);
            assert.ok(layout.authorBelowSort && layout.authorTouchH >= 44, `320px ${theme}: author filter wraps cleanly below sort+resolved with >=44px touch height: ${JSON.stringify(layout)}`);
            assert.ok(layout.dividerVisible && layout.dismissTouchH >= 44, `320px ${theme}: new divider visible with >=44px Mark read touch height: ${JSON.stringify(layout)}`);
            assert.ok(layout.noOverflow && layout.docFits, `320px ${theme}: zero horizontal overflow: ${JSON.stringify(layout)}`);
        }

        // Keyboard-open keeps single-row header: author filter and sort hide, Show resolved stays visible
        const kbState = await ev(`(() => {
            document.body.classList.add('keyboard-open');
            const author = getComputedStyle(document.querySelector('#artifact-viewer .ac-author-filter')).display;
            const sort = getComputedStyle(document.querySelector('#artifact-viewer .ac-sort')).display;
            const resolved = getComputedStyle(document.querySelector('#artifact-viewer .ac-showresolved')).display;
            document.body.classList.remove('keyboard-open');
            return { author, sort, resolved };
        })()`);
        assert.equal(kbState.author, 'none', 'keyboard-open hides author filter');
        assert.equal(kbState.sort, 'none', 'keyboard-open hides sort');
        assert.notEqual(kbState.resolved, 'none', 'keyboard-open keeps Show resolved');

        // Inline reply on a phone sheet keeps .ac-input, .ac-send, and .ac-cancel unobstructed (#30312), and Cancel restores the author filter
        await ev(`document.querySelector('#artifact-viewer .ac-replybox').click(); true`);
        await waitFor(`!!document.querySelector('#artifact-viewer .ac-card.ac-composing .ac-composer .ac-input')`, 'inline reply composer opens on phone');
        const replyHit = await ev(`(() => {
            const out = {};
            for (const k of ['.ac-input', '.ac-send', '.ac-cancel']) {
                const e = document.querySelector('#artifact-viewer .ac-composer ' + k);
                const b = e.getBoundingClientRect();
                const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
                out[k] = t === e || e.contains(t);
            }
            return out;
        })()`);
        assert.ok(replyHit['.ac-input'] && replyHit['.ac-send'] && replyHit['.ac-cancel'], `320px inline reply controls unobstructed: ${JSON.stringify(replyHit)}`);
        await ev(`document.querySelector('#artifact-viewer .ac-composer .ac-cancel').click(); true`);
        await waitFor(`!document.querySelector('#artifact-viewer .ac-card.ac-composing') && getComputedStyle(document.querySelector('#artifact-viewer .ac-author-filter')).display !== 'none'`, 'canceling reply restores author filter');

        // ── 3. Phone P1 (#30489/#30500): draft review mode with keyboard up at 320px & 390px — idle bottom "Add a comment…" composer must NOT cover inline reply buttons ──
        for (const [w, fullH] of [[320, 640], [390, 844]]) {
            const kbH = Math.round(fullH * 0.56);
            await Emulation.setDeviceMetricsOverride({ width: w, height: fullH, deviceScaleFactor: 1, mobile: true });
            await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await setupMock();
            await ev(`window.__draftMode = true; true`);

            await openDoc(HEX_MULTI);
            await waitFor(`!!document.querySelector('#artifact-viewer .ac-panel > .ac-composer[data-idle-whole]')`, `${w}px draft mode shows bottom idle whole-doc composer`);

            await ev(`document.querySelector('#artifact-viewer .ac-card[data-id="1"] .ac-replybox').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer .ac-card.ac-composing .ac-composer .ac-save-send')`, `${w}px inline draft reply opens with Save and Send`);

            // Emulate Android virtual keyboard shrinking viewport to 56% height; wait for mobile.js keyboard-open + viewer height to settle
            await Emulation.setDeviceMetricsOverride({ width: w, height: kbH, deviceScaleFactor: 1, mobile: true });
            await waitFor(`document.body.classList.contains('keyboard-open') && Math.round(document.getElementById('artifact-viewer').getBoundingClientRect().height) <= ${kbH} + 1`, `${w}px keyboard resize settled`);
            await ev(`(() => { const comp = document.querySelector('#artifact-viewer .ac-card.ac-composing .ac-composer'); comp.querySelector('.ac-input').focus({ preventScroll: true }); comp.scrollIntoView({ block: 'end' }); return true; })()`);

            const p1 = await ev(`(() => {
                const idle = document.querySelector('#artifact-viewer .ac-panel > .ac-composer[data-idle-whole]');
                const idleHidden = !idle || getComputedStyle(idle).display === 'none';
                const comp = document.querySelector('#artifact-viewer .ac-card.ac-composing .ac-composer');
                const hits = {};
                for (const sel of ['.ac-input', '.ac-add-image', '.ac-cancel', '.ac-send:not(.ac-save-send)', '.ac-save-send']) {
                    const e = comp.querySelector(sel);
                    const b = e.getBoundingClientRect();
                    const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
                    hits[sel] = { ok: !!t && (t === e || e.contains(t)), hit: t ? (t.tagName + (t.className ? '.' + String(t.className).trim().replace(/\s+/g, '.') : '')) : 'null' };
                }
                return { idleHidden, hits };
            })()`);
            assert.equal(p1.idleHidden, true, `${w}px kb: idle whole-doc composer hidden while replying: ${JSON.stringify(p1)}`);
            for (const [sel, res] of Object.entries(p1.hits)) {
                assert.equal(res.ok, true, `${w}px kb: inline reply ${sel} unobstructed (hit ${res.hit}): ${JSON.stringify(p1)}`);
            }

            await Emulation.setDeviceMetricsOverride({ width: w, height: fullH, deviceScaleFactor: 1, mobile: true });
            await ev(`document.querySelector('#artifact-viewer .ac-card.ac-composing .ac-cancel').click(); true`);
            await waitFor(`!document.querySelector('#artifact-viewer .ac-panel.ac-replying') && (() => { const n = document.querySelector('#artifact-viewer .ac-panel > .ac-composer[data-idle-whole], #artifact-viewer .ac-panel > .ac-whole'); return !!n && getComputedStyle(n).display !== 'none'; })()`, `${w}px canceling inline reply restores whole-doc comment control`);
        }

        console.log('PASS artifact_comments_new_and_author_browser: LRU cap, returning divider (newest/oldest/mark-read/own-post), author filter, 320px/390px phone & keyboard-up draft reply layout');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
