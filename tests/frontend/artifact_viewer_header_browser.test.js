// The file viewer's controls are ONE row (#12223, slice a of the compact viewer the operator approved, design 112a22a4): the name, the version chip ("v3 of 3" with its Previous and Next), the review's status, Comments, Approve and
// Request changes, and a ⋯ menu that holds Approve with a note, Open in new tab, Download and Details; Compare and the "newer version" line live in the version list that the chip opens. Before, the title row (with Details,
// Open in new tab, Comments, Download), the version bar and the review bar were three rows. A file with three versions and a pending review, the routes stubbed (artifact_versions_stub), 1280 px and 390 px (where the row may wrap to
// two). It prints the height of the controls above the file (the design's measurement) and asserts it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = require('./helpers/browser_shot')(Page);
    const heights = {};
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true], [360, 780, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(STUB);
            await ev(`(() => { const orig = window.fetch.bind(window); window.fetch = (u, o) => { const url = String(u);
                if (/\\/api\\/team-artifacts/.test(url)) return Promise.resolve(new Response(JSON.stringify(window.__reviewFixturePage(u, location.origin, { 'team-a': [{ id: '${H3}', name: 'release-plan.md', available:true,tags: ['for review', 'read'], produced_by: 'Writer A', media_type: 'text/markdown', size: 12000, created_at: new Date().toISOString() }] })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (/\\/api\\/board\\/team-a\\/artifacts\\?tag=(approved|reviewed)/.test(url)) return Promise.resolve(new Response(JSON.stringify({ artifacts: [], has_more: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (/\\/api\\/board\\/team-a\\/artifacts\\/[0-9a-f]{64}\\/review/.test(url) && o && o.method === 'POST') return Promise.resolve(new Response(JSON.stringify({ state: 'approved', changed: true, tags: ['approved'], review: { state: 'approved', at: new Date().toISOString() }, delivered: true, to: 'Writer A' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (/\\/api\\/board\\/team-a\\/artifacts\\/[0-9a-f]{64}\\/tags/.test(url) && o && o.method === 'PUT') return Promise.resolve(new Response(JSON.stringify({ tags: ['for review', 'read'] }), { status: 200, headers: { 'Content-Type': 'application/json' } })); // opening a for-review file marks it read (#9277)
                return orig(u, o); }; return true; })()`);
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { goal: 'Ship it', goalId: 3, goalTeam: 'team-a', task: 'A task', filename: 'release-plan-for-the-whole-company-spring-launch-final-draft-reviewed-by-legal-and-the-board-of-directors-and-the-press-office-version-three-of-three.md', board: 'team-a', from: 'Writer A · team-a' })).then(() => true)`);
            await waitFor(`!document.querySelector('#artifact-viewer').hasAttribute('aria-busy') && !!document.querySelector('.artifact-review-approve:not([hidden])') && !!document.querySelector('.av-current')`, `${w}: the viewer shows its review and versions`, 12000);
            if (mobile) {
                const title = await ev(`(() => { const n = document.querySelector('.artifact-viewer-title-name'), t = n.parentElement, r = n.getBoundingClientRect(), p = t.getBoundingClientRect(); return { role: n.getAttribute('role'), width: r.width, height: r.height, inside: r.left >= p.left - 1 && r.right <= p.right + 1 }; })()`);
                assert.ok(title.role === 'button' && title.width >= 44 && title.height >= 44 && title.inside, `${w}: clipped filename has a contained 44 px tap target: ${JSON.stringify(title)}`);
                await ev(`window.dispatchEvent(new Event('resize'));const n=document.querySelector('.artifact-viewer-title-name');n.focus();n.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));true`);
                assert.equal(await ev(`document.querySelector('.artifact-viewer-title-name').getAttribute('aria-expanded')`), 'true', `${w}: Enter expands the full filename after remeasurement`);
                await ev(`document.querySelector('.artifact-viewer-title-name').dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true}));window.dispatchEvent(new Event('resize'));true`);
                assert.equal(await ev(`document.querySelector('.artifact-viewer-title-name').getAttribute('aria-expanded')`), 'false', `${w}: Space collapses the filename and keeps its control`);
            }
            const g = await ev(`(() => { const d = document.querySelector('.artifact-viewer-content'), head = d.querySelector('.artifact-viewer-header'), body = d.querySelector('.artifact-viewer-body'), r = e => e && e.getBoundingClientRect(), top = e => { const b = r(e); return b && b.width ? Math.round(b.top + b.height / 2) : null; };
                const q = s => d.querySelector(s), inHead = e => !!e && head.contains(e), vis = e => !!e && !!e.getClientRects().length;
                return { above: Math.round(r(body).top - r(d).top) - (t => t && t.getClientRects().length ? Math.round(t.getBoundingClientRect().height) : 0)(d.querySelector('.vc-toolbar')), headH: Math.round(r(head).height), headRows: new Set([q('.artifact-viewer-title'), q('.av-current'), q('.artifact-review-state'), q('.artifact-review-approve'), q('.artifact-review-changes'), q('.artifact-viewer-more')].filter(vis).map(e => Math.round(top(e) / 24))).size,
                    inHead: { chip: inHead(q('.av-current')), state: inHead(q('.artifact-review-state')), approve: inHead(q('.artifact-review-approve')), changes: inHead(q('.artifact-review-changes')), more: inHead(q('.artifact-viewer-more')) },
                    visibleAtRest: { newtab: vis(q('.artifact-viewer-newtab')), download: vis(q('.artifact-viewer-download')), note: vis(q('.artifact-review-note')), compare: vis(q('.av-compare')), details: vis(q('.artifact-viewer-readers-toggle, .details-toggle')) },
                    rows: { versionBar: vis(q('.av-bar')) && !inHead(q('.av-bar')), reviewBar: vis(q('.artifact-review')) && !inHead(q('.artifact-review')) } }; })()`);
            heights[w] = g.above; console.log(`   ${w}: controls above the file ${g.above} px (header ${g.headH} px, ${g.headRows} line(s))`);
            await shot('viewer-header-' + w);
            assert.ok(await ev(`(() => { const d = document.querySelector('.artifact-viewer-content').getBoundingClientRect(); return [...document.querySelectorAll('.artifact-viewer-header .btn, .artifact-viewer-header .chip')].filter(e => e.getClientRects().length).every(e => { const r = e.getBoundingClientRect(); return r.left >= d.left - 1 && r.right <= d.right + 1; }); })()`), `${w}: every control of the header is inside the viewer (none is cut off at the edge)`);
            assert.ok(g.inHead.chip && g.inHead.state && (w <= 390 || (g.inHead.approve && g.inHead.changes)) && g.inHead.more, // on a phone Approve and Request changes are in the bottom bar (#12226, artifact_viewer_phone_browser)
                 `${w}: the version chip, the status, Approve, Request changes and the ⋯ button are all in the header row: ` + JSON.stringify(g.inHead));
            if (w <= 390) { // a phone's header (#15033): Details is an icon beside the filename, the version is one button with no Previous and Next, the statuses are one muted line, and the header is two lines
                const ph = await ev(`(() => { const q = s => document.querySelector('#artifact-viewer ' + s), vis = e => !!e && !!e.getClientRects().length; const bar = q('.av-bar'), cur = q('.av-current'), st = q('.artifact-review-state'), chips = q('.artifact-viewer-chips');
                    const r = e => e && e.getBoundingClientRect(); return { detailsButton: vis(q('.artifact-viewer-details')), detailsItem: !!q('.artifact-viewer-info-item') && getComputedStyle(q('.artifact-viewer-info-item')).display !== 'none', prev: vis(q('.av-prev')), next: vis(q('.av-next')), curBeforeStatus: !!cur && !!st && r(cur).left < r(st).left && Math.abs(r(cur).top - r(st).top) < 20, statusBg: st ? getComputedStyle(st).backgroundColor : '', curH: cur ? Math.round(r(cur).height) : 0, wide: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
                assert.ok(!ph.detailsButton && ph.detailsItem && !ph.prev && !ph.next && (ph.curH === 0 || ph.curBeforeStatus && ph.curH >= 43.5) && ph.statusBg === 'rgba(0, 0, 0, 0)' && !ph.wide, `${w}: Details is behind Info in the menu (task #26218), no Previous or Next, the version button then the status on one line, a 44 px version button: ` + JSON.stringify(ph));
                assert.ok(g.headRows <= 3, `${w}: the header is the name with Comments and ⋯, then the version and status, then the from line (it was four): ${g.headRows}`);
            }
            assert.ok(!g.rows.versionBar && !g.rows.reviewBar, `${w}: no separate version bar or review bar row: ` + JSON.stringify(g.rows));
            assert.ok(!g.visibleAtRest.newtab && !g.visibleAtRest.download && !g.visibleAtRest.note && !g.visibleAtRest.compare, `${w}: Open in new tab, Download, Approve with a note and Compare are in menus, not on the row: ` + JSON.stringify(g.visibleAtRest));
            assert.ok(w <= 390 ? g.headRows <= 4 : g.headRows === 1, `${w}: the controls are on ${w <= 390 ? 'at most four short lines (slice d makes the phone two plus a bottom bar)' : 'one line'}: ${g.headRows}`);
            assert.ok(g.above <= (w <= 390 ? 230 : 110), `${w}: the controls above the file take at most ${w <= 390 ? 230 : 110} px (they take ${g.above}; before: 168 at 1280 and 379 at 390): the from line and the header`);
            // opening Details hides none of the header's other buttons, and the open box has its own Hide details at its top right (#12786)
            const names = () => ev(`[...document.querySelectorAll('.artifact-viewer-header .btn, .artifact-viewer-header button, .artifact-viewer-header .chip')].filter(e => e.getClientRects().length).map(e => (e.className.toString().split(' ').slice(0, 2).join('.') + ':' + (e.textContent || '').trim().slice(0, 10)))`);
            const rest = await names();
            await ev(`document.querySelector('#artifact-viewer .details-toggle').click(); true`);
            await waitFor(`!document.querySelector('#artifact-viewer .artifact-viewer-readers').hidden`, `${w}: Details opens`, 5000);
            const open = await names();
            assert.deepEqual(open.filter(n => !/artifact-viewer-details/.test(n)), rest.filter(n => !/artifact-viewer-details/.test(n)), `${w}: opening Details hides none of the other header buttons (on a phone the Details icon appears beside the filename only while open, task #26218): ` + JSON.stringify([rest, open]));
            const hb = await ev(`(() => { const p = document.querySelector('#artifact-viewer .artifact-viewer-readers'), b = p.querySelector('.details-hide'), pr = p.getBoundingClientRect(), r = b.getBoundingClientRect(); return { text: b.textContent, right: Math.round(pr.right - r.right), top: Math.round(r.top - pr.top), shown: b.getClientRects().length > 0 }; })()`);
            assert.ok(hb.shown && hb.text === 'Hide details' && hb.right <= 24 && hb.top <= 12, `${w}: Hide details is at the top right of the box: ` + JSON.stringify(hb));
            await ev(`document.querySelector('#artifact-viewer .details-hide').click(); true`);
            const closedAgain = await ev(`({ hidden: document.querySelector('#artifact-viewer .artifact-viewer-readers').hidden, focus: document.activeElement && document.activeElement.classList.contains(innerWidth <= 768 ? 'artifact-viewer-more' : 'details-toggle') })`); // the visible Details icon receives focus again; on a phone the icon is gone once closed, so ⋯ (where Info is) does (task #26218)
            assert.deepEqual([closedAgain.hidden, closedAgain.focus], [true, true], `${w}: Hide details closes it and the keyboard goes back to Details`);
            assert.deepEqual(await names(), rest, `${w}: and the header is as it was`);
            // the ⋯ menu
            await ev(`document.querySelector('.artifact-viewer-more').click(); true`);
            await waitFor(`!!document.querySelector('.artifact-viewer-menu:not([hidden])')`, `${w}: the ⋯ menu opens`, 4000);
            const items = await ev(`[...document.querySelectorAll('.artifact-viewer-menu [role=menuitem]')].filter(e => e.getClientRects().length).map(e => e.textContent.trim())`);
            assert.deepEqual(items.filter(t => t !== 'Details' && t !== 'Info' && t !== 'Share' && t !== 'Copy text' && t !== 'Full screen' && t !== 'Exit full screen'), ['Approve with a note', 'Refuse', 'Dismiss', 'Wait for agent', 'Copy file ID', 'Copy version ID', 'Copy for an agent', 'Open in new tab', 'Download'], `${w}: the ⋯ menu holds the less used (Refuse too while a decision waits, #20241), and Dismiss for a file that waits on the person, in place of Remove from review (#27991, #13152; Details and Full screen when the layout needs them): ` + JSON.stringify(items));
            await ev(`document.querySelector('.artifact-viewer-more').click(); true`);
            // the version list holds Compare
            const vcOn = await ev(`!!document.querySelector('#artifact-viewer .vc-version') && document.querySelector('#artifact-viewer .vc-version').getClientRects().length > 0`); // the review dialog's version picker replaced the bar's list (task #23425)
            if (vcOn) {
                const pick = await ev(`(() => { const p = document.querySelector('#artifact-viewer .vc-version').getBoundingClientRect(), d = document.querySelector('.artifact-viewer-content').getBoundingClientRect(); return { left: Math.round(p.left - d.left), right: Math.round(d.right - p.right), width: Math.round(p.width) }; })()`);
                assert.ok(pick.left >= 0 && pick.right >= 0 && pick.width > 0, `${w}: the version picker is inside the dialog: ` + JSON.stringify(pick));
            } else {
                await ev(`document.querySelector('.av-current').click(); true`);
                await waitFor(`!!document.querySelector('.av-list:not([hidden])')`, `${w}: the version list opens`, 4000);
                const pop = await ev(`(() => { const p = document.querySelector('.av-pop').getBoundingClientRect(), d = document.querySelector('.artifact-viewer-content').getBoundingClientRect(), hit = document.elementFromPoint(p.right - 4, p.top + 12); return { left: Math.round(p.left - d.left), right: Math.round(d.right - p.right), width: Math.round(p.width), hitInside: !!hit && !!hit.closest('.av-pop'), hit: hit ? hit.tagName + '.' + hit.className : null, toasts: [...document.querySelectorAll('#toast-host .toast')].map(t => t.textContent.trim()).join(' | ') }; })()`);
                assert.ok(pop.left >= 0 && pop.right >= 0 && pop.hitInside, `${w}: the version list is inside the dialog (its right edge is not cut off, with a long file name): ` + JSON.stringify(pop));
                if (w <= 390) assert.ok(pop.width > (w <= 360 ? 280 : 300), `${w}: on a phone the version list is as wide as the dialog allows: ` + JSON.stringify(pop));
            }
            if (vcOn) assert.ok(await ev(`[...document.querySelectorAll('#artifact-viewer .vc-compare option')].some(o => /^v2/.test(o.textContent))`), `${w}: Compare with v2 is in the picker's baseline list (task #23425)`);
            else { assert.ok(await ev(`!!document.querySelector('.av-compare') && document.querySelector('.av-compare').getClientRects().length > 0 && document.querySelector('.av-compare').textContent.includes('Compare with v2')`), `${w}: Compare with v2 is in the version list`);
            await ev(`document.querySelector('.av-current').click(); true`); }
            // Approve closes the window (task #26937); an approval made elsewhere while it is open turns its status to Approved at once, and the two buttons go (#12112's leftover: it kept saying "Waiting for your review")
            // The viewer is reopening a file already marked read (#27498). The decision is still pending (#16670).
            assert.equal(await ev(`document.querySelector('.artifact-review-state').textContent`), 'Read, waiting for your decision', `${w}: before Approve the opened review still awaits a decision`);
            await ev(`document.querySelector('.artifact-review-approve').click(); true`);
            // The fixture has three open threads: Approve asks nothing about them (task #23920, the Operator), and they stay open
            await waitFor(`document.getElementById('artifact-viewer').hidden`, `${w}: Approve closes the window`, 4000);
            // the other two ways to approve while the file is open: Approve with a note (closes it too), and the Inbox row's own Approve (artifact_review.approveRow) (#12112's leftover)
            for (const how of ['note', 'row']) {
                await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'release-plan.md', board: 'team-a' })).then(() => true)`);
                await waitFor(`!!document.querySelector('.artifact-review-approve:not([hidden])')`, `${w}: reopened, waiting for the review (${how})`, 8000);
                assert.equal(await ev(`document.querySelector('.artifact-review-state').textContent`), 'Read, waiting for your decision', `${w}: reopened review (${how})`);
                if (how === 'note') {
                    await ev(`document.querySelector('.artifact-viewer-more').click(); true`);
                    // the More menu draws its items after the click: wait for the visible item instead of clicking it in the same tick (a flake on H too, task #26399)
                    await waitFor(`(() => { const b = document.querySelector('.artifact-review-note'); if (!b) return false; const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`, `${w}: the More menu shows Approve with a note`, 4000);
                    await ev(`document.querySelector('.artifact-review-note').click(); true`);
                    // #15545: the menu item opens the review form (one comment box); Approve with comment sends it
                    await waitFor(`!!document.querySelector('.artifact-review-form:not([hidden]) .artifact-review-approve-note')`, `${w}: the review form opens`, 4000);
                    await ev(`(() => { const t = document.getElementById('artifact-review-text'); t.value = 'Fine, mind the date.'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.artifact-review-approve-note').click(); return true; })()`);
                    // three open threads, and no question about them (task #23920)
                } else await ev(`import(${S} + 'artifact_review.js').then(r => import(${S} + 'server_base.js').then(b => r.approveRow(b.identityKey(undefined, 'team-a'), { id: '${H3}', name: 'release-plan.md', team: b.identityKey(undefined, 'team-a') }))).then(() => true)`);
                if (how === 'note') { await waitFor(`document.getElementById('artifact-viewer').hidden`, `${w}: Approve with a note closes the window`, 4000); continue; }
                await waitFor(`/^Approved/.test(document.querySelector('.artifact-review-state').textContent)`, `${w}: the status chip says Approved after Approve from the Inbox row`, 4000);
                assert.ok(await ev(`document.querySelector('.artifact-review-approve').hidden && document.querySelector('.artifact-review-changes').hidden`), `${w}: Approve and Request changes are gone once approved`);
                await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
            }
        }
        console.log('   heights before/after are in the lines above: ' + JSON.stringify(heights));
    } finally { await client.close(); }
    console.log('artifact_viewer_header_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
