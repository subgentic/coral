// Task #29957 (the Operator, from a phone: "Mobile buttons are not well placed in comments"): the change-request form's controls sit in two even rows at 360 and 390 px (Add image and Cancel, then Send request and Approve with comment, 44 px tall, as wide as the text box, nothing overlapping or past the edge), with Approve hidden too; the desktop row is unchanged.
// #20736 (the Operator, from a phone: "confusing on the phone, multiple approve request buttons"): after Request changes the note form shows Send request / Approve with comment / Cancel, and the viewer's
// bottom bar (Approve / Request changes / Close) used to sit under it too: two sets of Approve. While the form is open the bar is hidden and the form's three buttons are the only actions; Cancel brings the bar back.
// 390 px with touch and 1280 px, the routes stubbed (artifact_versions_stub).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[360, 780, true], [390, 844, true], [1280, 800, false]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(STUB);
            await ev(`(() => { const orig = window.fetch.bind(window); window.fetch = (u, o) => { const url = String(u);
                if (/\\/api\\/team-artifacts/.test(url)) return Promise.resolve(new Response(JSON.stringify(window.__reviewFixturePage(u, location.origin, { 'team-a': [{ id: '${H3}', name: 'release-plan.md', available:true,tags: ['for review'], produced_by: 'Writer A', media_type: 'text/markdown', size: 12000, created_at: new Date().toISOString() }] })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (/\\/api\\/board\\/team-a\\/artifacts\\?tag=(approved|reviewed)/.test(url)) return Promise.resolve(new Response(JSON.stringify({ artifacts: [], has_more: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (/\\/api\\/board\\/team-a\\/artifacts\\/[0-9a-f]{64}\\/review/.test(url) && o && o.method === 'POST') return Promise.resolve(new Response(JSON.stringify({ state: 'approved', changed: true, tags: ['approved'], review: { state: 'approved', at: new Date().toISOString() }, delivered: true, to: 'Writer A' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                return orig(u, o); }; return true; })()`);
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'release-plan-for-the-whole-company-spring-launch-final-draft-reviewed-by-legal-and-the-board-of-directors-and-the-press-office-version-three-of-three.md', board: 'team-a', from: 'Writer A · team-a' })).then(() => true)`);
            await waitFor(`!!document.querySelector('.artifact-review-approve:not([hidden])') && !!document.querySelector('.av-current')`, `${w}: the viewer shows its review and versions`, 12000);
            const approves = () => ev(`[...document.querySelectorAll('.artifact-viewer button')].filter(b => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden' && /^approve/i.test(b.textContent.trim())).map(b => b.textContent.trim())`);
            const foot = () => ev(`(f => getComputedStyle(f).display !== 'none' && f.getClientRects().length > 0)(document.querySelector('.artifact-viewer-foot'))`);
            if (mobile) {
                assert.equal(await foot(), true, `${w}: the bottom bar shows before the form opens`);
                assert.deepEqual(await approves(), ['Approve'], `${w}: one Approve before the form opens`);
            }
            await shot(`form-closed-${w}`);
            await ev(`document.querySelector('.artifact-review-changes').click(); true`);
            await waitFor(`!document.querySelector('.artifact-review-form').hidden`, `${w}: the change-request form opens`, 4000);
            await ev(framesJs(3));
            // The boxes of the form, its four controls and the text box (hidden ones are left out).
            const boxes = () => ev(`(() => { const f = document.querySelector('.artifact-review-form'); const r = e => { if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), h: Math.round(b.height) }; };
                return { form: r(f), text: r(f.querySelector('textarea')), add: r(f.querySelector('.ac-add-image')), send: r(f.querySelector('button[type=submit]')), approve: r(f.querySelector('.artifact-review-approve-note')), cancel: r(f.querySelector('.artifact-review-cancel')), scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth }; })()`);
            const overlap = (p, q) => p.l < q.r && q.l < p.r && p.t < q.b && q.t < p.b;
            const check = async (label, approveShown) => {
                const x = await boxes();
                const all = [x.add, x.send, x.cancel, ...(approveShown ? [x.approve] : [])];
                assert.ok(all.every(Boolean), `${w} ${label}: every control is drawn`);
                if (!approveShown) assert.equal(x.approve, null, `${w} ${label}: Approve with comment is not drawn`);
                for (const [i, p] of all.entries()) for (const q of all.slice(i + 1)) assert.ok(!overlap(p, q), `${w} ${label}: no two controls overlap`);
                assert.ok(all.every(p => p.l >= x.form.l - 1 && p.r <= x.form.r + 1), `${w} ${label}: every control is inside the form`);
                assert.ok(x.scrollW <= x.innerW, `${w} ${label}: no sideways scroll`);
                if (mobile) {
                    assert.ok(all.every(p => p.h >= 44), `${w} ${label}: every control is at least 44 px tall (${JSON.stringify(all.map(p => p.h))})`);
                    // Two even rows: Add image and Cancel, then the decision; the left edge and the right edge of the rows are the text box's.
                    assert.ok(Math.abs(x.add.t - x.cancel.t) <= 1 && x.add.r < x.cancel.l, `${w} ${label}: Add image (left) and Cancel (right) share a row`);
                    assert.ok(Math.abs(x.add.l - x.text.l) <= 2 && Math.abs(x.cancel.r - x.text.r) <= 2, `${w} ${label}: the helper row spans the text box`);
                    assert.ok(x.send.t >= x.add.b - 1, `${w} ${label}: the decision row is under the helper row`);
                    assert.ok(Math.abs(x.send.l - x.text.l) <= 2, `${w} ${label}: Send request starts at the text box's left edge`);
                    if (approveShown) assert.ok(Math.abs(x.approve.r - x.text.r) <= 2, `${w} ${label}: Approve with comment ends at the text box's right edge`);
                    else assert.ok(Math.abs(x.send.r - x.text.r) <= 2, `${w} ${label}: Send request alone fills the row`);
                } else {
                    assert.ok(x.send.t < x.add.b + 40 && Math.abs(x.send.t - x.cancel.t) <= 2, `${w} ${label}: desktop keeps the buttons on one row`);
                }
            };
            await check('with Approve', true);
            await shot(`form-layout-${w}`);
            await ev(`document.querySelector('.artifact-review-approve-note').hidden = true; true`);
            await ev(framesJs(2));
            await check('without Approve', false);
            await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
        }
    } finally { await client.close(); }
    console.log('artifact_review_form_layout_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
