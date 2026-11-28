// Approving an item in Needs you keeps the person's place (#11558, the operator, clearing their inbox): the list does not jump to the top, the scroll stays where it was and the focus moves to the next row's first control (or
// the previous row's, at the end of the list). A long list of 40 review rows, the team's artifact list and the approve write stubbed in the page. 1280 and 390, on the Needs you ledger (v19): the file is approved in its viewer, and Close comes back to the same place.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'place-' + Date.now().toString(36);
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const T = '#group-table-view';
    const S = `(window.__coralStatic || '/static/')`;
    const N = 40;
    const name = i => 'plan-' + String(i).padStart(2, '0') + '.md';
    // the element that scrolls the rows: the nearest ancestor of the table body that overflows, else the page
    const SCROLLER = `(() => { for (let e = document.querySelector('${T} .nl-row'); e; e = e.parentElement) { const o = getComputedStyle(e).overflowY; if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 1) return e; } return document.scrollingElement; })()`;
    const state = () => ev(`(() => { const s = ${SCROLLER}, rows = [...document.querySelectorAll('${T} .nl-row')], a = document.activeElement, tr = a && a.closest ? a.closest('.nl-row') : null;
        return { top: Math.round(s.scrollTop), names: rows.map(r => (r.textContent.match(/plan-\\d+\\.md/) || [''])[0]), focusRow: tr ? (tr.textContent.match(/plan-\\d+\\.md/) || [''])[0] : '', focusTag: a ? a.tagName : '', inView: (n) => 0 }; })()`);
    const rowOf = n => `[...document.querySelectorAll('${T} .nl-row')].find(r => (r.textContent.match(/plan-\\d+\\.md/) || [''])[0] === '${name(n)}')`;
    // the ledger (Needs you v19): a file is decided in its viewer, opened from the row's name; the viewer's Approve clears the row and Close goes back to the list
    const approve = async n => {
        await ev(`(() => { const r = ${rowOf(n)}; r.scrollIntoView({ block: 'center' }); return true; })()`); await ev(framesJs(3));
        const before = await state();
        await ev(`(() => { const b = (${rowOf(n)}).querySelector('.nl-file-open'); b.focus(); b.click(); return true; })()`); // a click puts the keyboard on the name, as a person's does
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-review-approve') && !document.querySelector('#artifact-viewer .artifact-review-approve').hidden && !document.querySelector('#artifact-viewer .artifact-review-approve').disabled`, at() + 'the viewer offers Approve for ' + name(n), 10000);
        await ev(`document.querySelector('#artifact-viewer .artifact-review-approve').click(); true`);
        await waitFor(`!(${rowOf(n)})`, at() + name(n) + ' leaves the list', 8000).catch(() => {});
        await ev(`(() => { const c = document.querySelector('#artifact-viewer .artifact-viewer-close'); if (c && c.getClientRects().length) c.click(); return true; })()`);
        await ev(framesJs(6));
        return before;
    };
    let at = () => '';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` }); // the Inbox's list is read before a test can set its order: oldest first, set before the page loads (newest first is the default, #11552)
        for (const [w, h, mobile] of [[1280, 700, false], [390, 700, true]]) {
            const atW = `${w} px: `; at = () => atW;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = i => ({ id: hex(i), name: 'plan-' + String(i).padStart(2, '0') + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (${N} - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(i), produced_by: 'Plan Writer', session_id: 's' + i });
                window.__items = Array.from({ length: ${N} }, (_, k) => item(k + 1));
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': window.__items}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin), m = u.pathname.match(/^\\/api\\/board\\/${team}\\/artifacts(?:\\/([0-9a-f]{64})\\/(review|tags))?$/);
                    if (u.pathname.endsWith('/review-drafts')) return json({ drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
                    if (!m) return original(url, opts);
                    if (!m[1]) return json({ project: '${team}', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    const it = window.__items.find(a => a.id === m[1]);
                    if (m[2] === 'review') { it.tags = it.tags.filter(t => t !== 'for review').concat('approved'); return json({ id: it.id, state: 'approved', changed: true, tags: it.tags, delivered: true, to: 'Plan Writer', review: { state: 'approved', at: new Date().toISOString() } }); }
                    return json({ id: it.id, tags: it.tags }); };
                return true; })()`);
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' })); window.switchNavTab('hub-inbox'); true`); // the ledger (v19) lists newest first whatever the saved sort: plan-40 is the first row, plan-01 the last
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === ${N}`, atW + 'forty review rows', 15000);
            await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`); // the files not tied to a goal are one folded group (v19): opened, as the person would, to work down the list
            await ev(framesJs(3));

            // approve a row in the middle of the list
            const before = await approve(20);
            const after = await state();
            check(!after.names.includes(name(20)) && after.names.length === N - 1, atW + 'the row is gone: ' + after.names.length);
            check(before.top > 200 && Math.abs(after.top - before.top) <= 80, atW + 'the list stays where it was (scroll ' + before.top + ' to ' + after.top + ')');
            check(after.focusRow === name(19), atW + 'the focus moves to the next row (' + name(19) + '): ' + JSON.stringify({ row: after.focusRow, tag: after.focusTag }));

            // the last row: the focus goes to the one before it
            await approve(1);
            const last = await state();
            check(last.focusRow === name(2), atW + 'at the end of the list the focus goes to the previous row (' + name(2) + '): ' + JSON.stringify({ row: last.focusRow, tag: last.focusTag }));
            check(last.top > 200, atW + 'and the list is not at the top (scroll ' + last.top + ')');
            await removeBoards(ev, [team]).catch(() => {});
        }
    } finally { try { await restoreLaunchNotice(ev); } catch (e) {} await ev(`localStorage.removeItem('coral-inbox-needs-filters'); true`).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('inbox_keep_place_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
