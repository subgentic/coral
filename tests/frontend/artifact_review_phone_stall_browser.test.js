// Task #26584 (the Operator, from a phone: "There is no approve button on mobile"): the artifact viewer sat on "Review: Loading…" with no Approve or Request changes. The review's state is one read; when it
// never answers, the viewer must not wait for good: at 390 it says "Review: could not be loaded." with a "Retry" button of 44 px, and that button brings Approve and Request changes (44 px) once the read answers. The routes are stubbed (artifact_versions_stub).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(STUB);
        await ev(`(() => { const orig = window.fetch.bind(window); window.__reviewHangs = true; window.fetch = (u, o) => { const url = String(u);
            if (/\\/api\\/team-artifacts/.test(url)) return window.__reviewHangs ? new Promise(() => {}) : Promise.resolve(new Response(JSON.stringify(window.__reviewFixturePage(u, location.origin, { 'team-a': [{ id: '${H3}', name: 'release-plan.md', available: true, tags: ['for review'], produced_by: 'Writer A', media_type: 'text/markdown', size: 12000, created_at: new Date().toISOString() }] })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            if (/\\/api\\/board\\/team-a\\/artifacts\\?tag=(approved|reviewed)/.test(url)) return Promise.resolve(new Response(JSON.stringify({ artifacts: [], has_more: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            return orig(u, o); }; return true; })()`);
        await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'release-plan.md', board: 'team-a', from: 'Writer A · team-a' })).then(() => true)`);
        await waitFor(`!!document.querySelector('.artifact-viewer-metadata-status')?.textContent.includes('Review: Loading')`, 'the review is loading', 5000);
        await waitFor(`!!document.querySelector('.artifact-review-retry')`, 'the viewer says the review could not be loaded, with Retry (not an endless Loading)', 20000);
        const said = await ev(`document.querySelector('.artifact-viewer-metadata-status').textContent`);
        assert.match(said, /Review: could not be loaded/, said);
        assert.ok(!/Review: Loading/.test(said), 'no endless Loading: ' + said);
        await shot('phone-stall-retry-390');
        const again = await ev(`(() => { const b = document.querySelector('.artifact-review-retry'), r = b.getBoundingClientRect(); return { h: r.height, in: r.left >= 0 && r.right <= innerWidth }; })()`);
        assert.ok(again.h >= 44 && again.in, 'Retry is 44 px and on screen: ' + JSON.stringify(again));
        await ev(`window.__reviewHangs = false; document.querySelector('.artifact-review-retry').click(); true`);
        await waitFor(`!!document.querySelector('.artifact-review-approve:not([hidden])') && !!document.querySelector('.artifact-review-changes:not([hidden])')`, 'Retry brings Approve and Request changes', 12000);
        await shot('phone-approve-after-retry-390');
        const boxes = await ev(`[...document.querySelectorAll('.artifact-review-approve, .artifact-review-changes')].map(b => { const r = b.getBoundingClientRect(); const a = parseFloat(getComputedStyle(b, '::after').height) || 0; return { h: r.height, touch: Math.max(r.height, a), in: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight }; })`);
        assert.ok(boxes.length === 2 && boxes.every(b => b.touch >= 44 && b.in), 'Approve and Request changes have a 44 px touch target and are on screen: ' + JSON.stringify(boxes));
        console.log('PASS the stalled review says so with a 44 px Retry, and Retry brings Approve at 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e.message); process.exit(1); });
