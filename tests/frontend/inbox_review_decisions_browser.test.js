// Deny and Dismiss on a review row of Needs you (#11552, the approved action set): Deny opens "Deny this?" with an optional reason (Cancel sends nothing), sends { decision: 'deny', reason } and the row leaves; Dismiss sends { decision: 'ignore' }
// and says so with Undo, which sends { decision: 'unignore' } and the row is back; neither posts anything else (no message, no comment: the silent rule); each keeps the person's place (scroll, focus on the next row). 1440 (the four words)
// and 390 (the phone: Deny and Dismiss are in the row's three dots). 30 review rows, the team's artifact list and the review route stubbed in the page, as the Lead's server answers.
const { connect } = require('./agent_view_harness');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'decide-' + Date.now().toString(36);
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const T = '#group-table-view';
    const S = `(window.__coralStatic || '/static/')`;
    const N = 30;
    const name = i => 'plan-' + String(i).padStart(2, '0') + '.md';
    const SCROLLER = `(() => { for (let e = document.querySelector('${T} .nl-row'); e; e = e.parentElement) { const o = getComputedStyle(e).overflowY; if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 1) return e; } return document.scrollingElement; })()`;
    const state = () => ev(`(() => { const s = ${SCROLLER}, rows = [...document.querySelectorAll('${T} .nl-row.nl-file')], a = document.activeElement, tr = a && a.closest ? a.closest('.nl-row') : null;
        return { top: Math.round(s.scrollTop), names: rows.map(r => (r.textContent.match(/plan-\\d+\\.md/) || [''])[0]), focusRow: tr ? (tr.textContent.match(/plan-\\d+\\.md/) || [''])[0] : '' }; })()`);
    // On the ledger (#22094) a file is an article.nl-row.nl-file: its decisions are in its ⋯ menu (and the viewer), not words on the row; the files with no goal sit in a closed group until a question waits
    const fileRow = f => `[...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => r.textContent.includes(${JSON.stringify(f)}))`;
    const expand = () => ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`);
    const toRow = n => ev(`(${fileRow(name(n))}).scrollIntoView({ block: 'center' }); true`); // the row, not its button: a phone's buttons are out of sight (#11671), and scrolling to one scrolls to nowhere
    const calls = () => ev(`window.__calls`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` }); // the ledger is always newest first (v19): plan-30 at the top, so the row beside plan-15 is plan-14 below it; the stored sort is left for the old table
        for (const [w, h, mobile] of [[1440, 700, false], [390, 700, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = i => ({ id: hex(i), name: 'plan-' + String(i).padStart(2, '0') + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (${N} - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(i), produced_by: 'Plan Writer', session_id: 's' + i });
                window.__items = Array.from({ length: ${N} }, (_, k) => item(k + 1)); window.__calls = [];
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': window.__items}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin), method = (opts.method || 'GET').toUpperCase(), m = u.pathname.match(/^\\/api\\/board\\/${team}\\/artifacts(?:\\/([0-9a-f]{64})\\/(review|tags))?$/);
                    if (u.pathname.endsWith('/review-drafts')) return json({ drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
                    if (method !== 'GET' && /^\\/api\\/board\\//.test(u.pathname)) window.__calls.push({ method, path: u.pathname.replace('/api/board/${team}', ''), body: opts.body ? JSON.parse(opts.body) : null });
                    if (!m) return original(url, opts);
                    if (!m[1]) return json({ project: '${team}', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    const it = window.__items.find(a => a.id === m[1]), body = opts.body ? JSON.parse(opts.body) : {};
                    if (m[2] === 'review') {
                        const strip = t => it.tags.filter(x => x !== t);
                        if (body.decision === 'deny') { it.tags = strip('for review').concat('denied'); return json({ id: it.id, state: 'denied', delivered: true, to: 'Plan Writer', review: { state: 'denied', at: new Date().toISOString() } }); }
                        if (body.decision === 'ignore') { it.tags = strip('for review').concat('ignored'); return json({ id: it.id, delivered: false, tags: it.tags }); }
                        if (body.decision === 'unignore') { it.tags = strip('ignored').concat('for review'); return json({ id: it.id, delivered: false, tags: it.tags }); }
                        it.tags = strip('for review').concat('approved'); return json({ id: it.id, state: 'approved', delivered: true, to: 'Plan Writer', review: { state: 'approved', at: new Date().toISOString() } });
                    }
                    return json({ id: it.id, tags: it.tags }); };
                return true; })()`);
            await ev(`localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' })); window.switchNavTab('hub-inbox'); true`); // the ledger shows newest first whatever is stored (plan-30 first)
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row.nl-file').length === ${N}`, at + 'thirty review rows', 15000); await expand();
            await ev(framesJs(3));
            // the controls of an action: the selection bar's Dismiss, the viewer's Refuse
            const phoneSelectStart = () => ev(`(() => { const b = document.querySelector('.nl-phone-select'); if (b && b.getClientRects().length) b.click(); return true; })()`);
            const dismissViaBar = async f => { // the selection bar's Dismiss (the ledger's way to take a file out), on every width
                await phoneSelectStart();
                await waitFor(`!!(${fileRow(f)})`, at + 'the row to select', 8000);
                await ev(`(${fileRow(f)}).querySelector('.nl-check').click(); true`);
                await waitFor(`!!document.querySelector('.nl-summary') && /1 selected/.test(document.querySelector('.nl-summary').textContent)`, at + 'one selected in the bar', 6000);
                await ev(`(() => { const b = [...document.querySelectorAll('.nl-summary button')].find(b => (b.getAttribute('aria-label') || b.textContent).trim().startsWith('Dismiss')); b.focus({ preventScroll: true }); b.click(); return true; })()`); /* focused first, as a press focuses it (without scrolling to it, as a press does not): the bar's keepPlace moves the keyboard to the row beside only when the pressed button goes with its row (a bare click() leaves the focus where the Refuse above put it, task #22279) */
            };
            const refuseInViewer = async f => { // Deny is the viewer's Refuse (the same final no, #15284): the file opens from its row
                await ev(`(${fileRow(f)}).querySelector('.nl-file-open').click(); true`);
                await waitFor(`!!document.querySelector('#artifact-viewer .artifact-review-refuse') && !document.querySelector('#artifact-viewer .artifact-review-refuse').hidden`, at + 'the viewer offers Refuse', 10000);
                await ev(`document.querySelector('#artifact-viewer .artifact-review-refuse').click(); true`);
            };
            const closeViewer = () => ev(`(() => { const c = document.querySelector('#artifact-viewer .artifact-viewer-close'); if (c && c.getClientRects().length) c.click(); return true; })()`);

            // Deny: Cancel sends nothing
            await toRow(10); await ev(framesJs(3)); await refuseInViewer(name(10));
            await waitFor(`document.querySelector('dialog.inbox-deny-dialog[open]')`, at + 'the Deny dialog opens', 4000);
            check(await ev(`document.querySelector('dialog.inbox-deny-dialog h2').textContent === 'Refuse ${name(10)}?' && !!document.querySelector('dialog.inbox-deny-dialog textarea') && document.activeElement.tagName === 'TEXTAREA'`), at + 'the dialog asks "Refuse plan-10.md?" with a reason box, focused');
            await ev(`[...document.querySelectorAll('dialog.inbox-deny-dialog button')].find(b => b.textContent === 'Cancel').click(); true`);
            await waitFor(`!document.querySelector('dialog.inbox-deny-dialog')`, at + 'Cancel closes it', 4000); await closeViewer();
            check((await calls()).filter(c => c.path.endsWith('/review')).length === 0 && (await state()).names.includes(name(10)), at + 'Cancel sends no decision and the row stays (opening the file marks it read, nothing more): ' + JSON.stringify(await calls()));

            // Deny with a reason: sent, the row leaves, the place is kept
            await toRow(10); await ev(framesJs(3)); const before = await state();
            await refuseInViewer(name(10));
            await waitFor(`document.querySelector('dialog.inbox-deny-dialog[open]')`, at + 'the Deny dialog opens again', 4000);
            await ev(`const t = document.querySelector('dialog.inbox-deny-dialog textarea'); t.value = 'Not what we asked for'; t.dispatchEvent(new Event('input', { bubbles: true })); [...document.querySelectorAll('dialog.inbox-deny-dialog button')].find(b => b.textContent === 'Refuse').click(); true`);
            await waitFor(`!(${fileRow(name(10))})`, at + 'the refused row leaves', 8000).catch(() => {}); await closeViewer();
            await ev(framesJs(6)); const afterDeny = await state();
            const denied = (await calls()).filter(c => c.path.endsWith('/review'));
            check(denied.length === 1 && denied[0].body.decision === 'deny' && denied[0].body.reason === 'Not what we asked for', at + 'one review call: deny with the reason: ' + JSON.stringify(denied));
            check(!afterDeny.names.includes(name(10)) && Math.abs(afterDeny.top - before.top) <= 80, at + 'Refuse keeps the place: scroll ' + before.top + ' to ' + afterDeny.top + ' (the focus goes back to the list with the viewer; the next-row focus is pinned on the bulk Dismiss below)');
            check(await ev(`!![...document.querySelectorAll('.toast')].find(t => /Refused plan-10\\.md/.test(t.textContent))`), at + 'a toast says it was refused');

            // Dismiss: sent with no reason, Undo in the toast
            await ev(`window.__calls = []; document.querySelectorAll('.toast').forEach(t => t.remove()); true`);
            await toRow(15); await ev(framesJs(3)); const b2 = await state();
            await dismissViaBar(name(15));
            await waitFor(`!(${fileRow(name(15))})`, at + 'the ignored row leaves', 8000).catch(() => {});
            await ev(framesJs(6)); const afterIgnore = await state();
            const ignored = await calls();
            check(ignored.length === 1 && ignored[0].path.endsWith('/review') && ignored[0].body.decision === 'ignore' && !('reason' in ignored[0].body), at + 'one call: ignore, nothing else (no message, no comment): ' + JSON.stringify(ignored));
            check(!afterIgnore.names.includes(name(15)) && Math.abs(afterIgnore.top - b2.top) <= 80 && afterIgnore.focusRow === name(14), at + 'Dismiss keeps the place: scroll ' + b2.top + ' to ' + afterIgnore.top + ', focus on ' + JSON.stringify(afterIgnore.focusRow));
            const toast = await ev(`(() => { const t = [...document.querySelectorAll('.toast')].find(x => /^Dismissed 1/.test(x.textContent.trim())); return t ? { undo: !!([...t.querySelectorAll('button')].find(b => b.textContent.trim() === 'Undo')) } : null; })()`);
            check(!!toast && toast.undo, at + 'a toast says "Dismissed 1" with Undo: ' + JSON.stringify(toast));
            await ev(`[...document.querySelectorAll('.toast')].find(x => /^Dismissed 1/.test(x.textContent.trim())).querySelectorAll('button').forEach(b => { if (b.textContent.trim() === 'Undo') b.click(); }); true`);
            await waitFor(`!!(${fileRow(name(15))})`, at + 'Undo brings the row back', 8000).catch(() => {});
            const all = await calls();
            check(all.length === 2 && all[1].body.decision === 'unignore' && all.every(c => c.path.endsWith('/review')), at + 'Undo sends unignore, and every call was the review route: ' + JSON.stringify(all));
            check((await state()).names.includes(name(15)), at + 'the row is back in the list');

            // a file name with a hidden character (an agent's text) is written out wherever the row names it: the button, the dialog title, the toast (Security's SHOULD)
            await ev(`window.__items.push({ id: (99).toString(16).padStart(64, '0'), name: 'bidi\\u202e.md', media_type: 'text/markdown', size: 30, created_at: new Date().toISOString(), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + (99).toString(16).padStart(64, '0'), produced_by: 'Plan Writer', session_id: 's99' }); import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`);
            await waitFor(`!!(${fileRow('bidi')})`, at + 'the row with the hidden character', 8000); await expand();
            const marked = await ev(`(() => { const r = ${fileRow('bidi')}, labels = [r, ...r.querySelectorAll('[aria-label]')].map(b => b.getAttribute('aria-label') || '').filter(l => /bidi/.test(l)); return { labels, raw: labels.some(l => l.includes('\\u202e')) }; })()`);
            check(marked.labels.length >= 2 && !marked.raw && marked.labels.every(l => l.includes('<U+202E>')), at + 'the row labels name the file with the hidden character written out: ' + JSON.stringify(marked));
            await ev(`window.__bidi = true; (${fileRow('bidi<U+202E>.md')}).scrollIntoView({ block: 'center' }); true`);
            await refuseInViewer('bidi<U+202E>.md');
            await waitFor(`document.querySelector('dialog.inbox-deny-dialog[open]')`, at + 'the Deny dialog of that file opens', 4000);
            check(await ev(`(() => { const t = document.querySelector('dialog.inbox-deny-dialog h2').textContent; return t === 'Refuse bidi<U+202E>.md?' && !t.includes('\\u202e'); })()`), at + 'the dialog title writes the hidden character out');
            await ev(`[...document.querySelectorAll('dialog.inbox-deny-dialog button')].find(b => b.textContent === 'Cancel').click(); true`);
            await removeBoards(ev, [team]).catch(() => {});
        }
    } finally { try { await restoreLaunchNotice(ev); } catch (e) {} await ev(`localStorage.removeItem('coral-inbox-needs-filters'); true`).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('inbox_review_decisions_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
