// Task #27032 (UI Accessibility's two SHOULDs on task #26939): the review window holds its final layout while it loads, and
// 1. a reader that never answers does not keep that hold for good: it ends by its 8 s deadline, before the review read gives up (12 s), and at once when the person presses Comments (the column then hides);
// 2. the lasting "Review: could not be loaded" line and its Retry get their own room under the document, not drawn over its last lines (the status line is a zero-height overlay only while it says Loading),
//    and a phone's open Comments sheet ends above that line, as it does above the footer.
// At 1280 and at a 390 phone, with the review's state read stalled. The routes are stubbed (artifact_versions_stub).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    const failures = [];
    const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(STUB);
            // the review's state read never answers; the rest answers at once, the review drafts as a server that has them
            await ev(`(() => { const orig = window.fetch.bind(window); window.fetch = (u, o) => { const url = String(u);
                if (/\\/api\\/team-artifacts/.test(url)) return new Promise(() => {});
                if (url.includes('/review-drafts')) return Promise.resolve(new Response(JSON.stringify({ drafts_supported: true, drafts: [], count: 0, revision: 0, can_write: true, can_send: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })); // a draft review, as a real server answers (the shared stub has none)
                if (/\\/api\\/board\\/team-a\\/artifacts\\?tag=(approved|reviewed)/.test(url)) return Promise.resolve(new Response(JSON.stringify({ artifacts: [], has_more: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                return orig(u, o); }; return true; })()`);
            const opened = Date.now();
            await ev(`window.__holdSeen = false; import(${S} + 'artifact_viewer.js').then(v => { v.openArtifactViewer('${H3}', { filename: 'release-plan.md', board: 'team-a', from: 'Writer A · team-a', review: true }); window.__holdSeen = document.querySelector('#artifact-viewer').classList.contains('av-holding'); return true; })`);
            check(await ev('window.__holdSeen'), `${w}: the window opens holding its layout`);
            await waitFor(`!!document.querySelector('.artifact-viewer-metadata-status')?.textContent.includes('Review: Loading')`, `${w}: the review is loading`, 5000);
            const held = `document.querySelector('#artifact-viewer').classList.contains('av-holding')`;
            await waitFor(`(() => { const t = performance.now(); return !window.__t0 ? (window.__t0 = t, false) : t - window.__t0 > 2000; })()`, `${w}: 2 s into the open`, 5000);
            check(await ev(held), `${w}: 2 s in, with a reader still out, the window still holds its shape`);
            const released = await waitFor(`!${held}`, `${w}: the hold ends`, 11000).then(() => true, () => false);
            const ms = Date.now() - opened;
            check(released && ms < 11500, `${w}: with the review read stalled, the hold ends by its deadline, before the read gives up at 12 s (${released ? ms + ' ms' : 'still held after 11 s'})`);
            check(await ev(`document.querySelector('.artifact-viewer-metadata-status').textContent.includes('Review: Loading')`), `${w}: and the review is still loading then`);
            await waitFor(`!!document.querySelector('.artifact-review-retry')`, `${w}: the viewer says the review could not be loaded, with Retry`, 20000);
            await shot(`hold-deadline-failed-${w}`);
            const room = await ev(`(() => { const v = document.querySelector('#artifact-viewer'), main = v.querySelector('.artifact-viewer-main').getBoundingClientRect(), line = [...v.querySelectorAll('.artifact-viewer-metadata-status > [role=status]')][0], r = document.querySelector('.artifact-review-retry').getBoundingClientRect(), t = line.getBoundingClientRect();
                const x = r.left + r.width / 2, y = r.top + r.height / 2; return { mainBottom: Math.round(main.bottom), lineTop: Math.round(t.top), retryTop: Math.round(r.top), onTop: document.elementFromPoint(x, y)?.closest('.artifact-review-retry') !== null, at: (e => e ? (e.id ? '#' + e.id + ' ' : '') + String(e.className || e.tagName) + ' < ' + String(e.parentElement?.className || '') : '')(document.elementFromPoint(x, y)), inView: r.bottom <= innerHeight + 1 }; })()`);
            check(room.lineTop >= room.mainBottom - 1 && room.retryTop >= room.mainBottom - 1, `${w}: "could not be loaded" and Retry sit under the document, not over its last lines: ${JSON.stringify(room)}`);
            check(room.inView && room.onTop, `${w}: Retry is on screen and the one thing under its centre (at 390 the open Comments sheet ends above it): ${JSON.stringify(room)}`);
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); window.__t0 = 0; true`);
            if (mobile) continue;
            // the person presses Comments while a reader is still out: the hold ends then, and the press hides the column
            await ev(`import(${S} + 'artifact_viewer.js').then(v => { v.openArtifactViewer('${H3}', { filename: 'release-plan.md', board: 'team-a', from: 'Writer A · team-a', review: true }); return true; })`);
            const toggle = `document.querySelector('#artifact-viewer .ac-toggle')`, panel = `document.querySelector('#artifact-viewer .artifact-viewer-main > .ac-panel')`;
            await waitFor(`!!${toggle} && ${toggle}.getClientRects().length > 0 && getComputedStyle(${toggle}).visibility === 'visible' && (${panel}?.getBoundingClientRect().width || 0) > 100`, `${w}: the Comments button and the column`, 8000);
            check(await ev(held), `${w}: before the press the window holds its shape`);
            const state = `(() => { const v = document.querySelector('#artifact-viewer'), p = ${panel}; return v.className + ' | ' + [...v.attributes].map(a => a.name).filter(n => n.startsWith('data-')).join(',') + ' | panel ' + (p ? p.className : '-'); })()`;
            const before = await ev(state);
            await ev(`${toggle}.click(); true`);
            const hid = await waitFor(`!${held} && !((${panel}?.getBoundingClientRect().width || 0) > 1)`, `${w}: Comments hides the column`, 2000).then(() => true, () => false);
            check(hid, `${w}: pressing Comments while a reader is out ends the hold and hides the column: ${JSON.stringify(await ev(`({ held: ${held}, panel: Math.round(${panel}?.getBoundingClientRect().width || 0) })`))} before: ${before} after: ${await ev(state)}`);
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('PASS a stalled reader does not keep the hold, and a failed review load has its own room, at 1280 and 390');
})().catch(e => { console.error(e.message); process.exit(1); });
