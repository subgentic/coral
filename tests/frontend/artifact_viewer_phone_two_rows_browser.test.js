// The file viewer's phone header is two compact rows (task #26218, the approved phone report's proposal 1, mock a866af1c): row one is the name, a small Comments pill (an icon and the count), ⋯ and ×;
// row two is the review's status and a 'v3' chip on the left and File | Changes on the right; Request changes and Approve are a 36 px bar. Info and Share are items of ⋯, Full screen is gone.
// 390 and 360 px with touch, the routes stubbed (artifact_versions_stub). A computer's header is not touched (artifact_viewer_header_browser and the others).
const assert = require('node:assert/strict');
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
        for (const [w, h] of [[390, 844], [360, 780]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(STUB);
            await ev(`(() => { const orig = window.fetch.bind(window); window.fetch = (u, o) => { const url = String(u);
                if (/\\/api\\/team-artifacts/.test(url)) return Promise.resolve(new Response(JSON.stringify(window.__reviewFixturePage(u, location.origin, { 'team-a': [{ id: '${H3}', name: 'phone-layout-spec.md', available: true, tags: ['for review'], produced_by: 'Writer A', media_type: 'text/markdown', size: 12000, created_at: new Date().toISOString() }] })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (/\\/api\\/board\\/team-a\\/artifacts\\?tag=(approved|reviewed)/.test(url)) return Promise.resolve(new Response(JSON.stringify({ artifacts: [], has_more: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (/\\/reveal$/.test(url)) return Promise.resolve(new Response(JSON.stringify({ local_operator: true, finder: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                return orig(u, o); }; return true; })()`);
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'phone-layout-spec.md', board: 'team-a', from: 'Writer A · team-a', server: 'local' })).then(() => true)`);
            await waitFor(`!!document.querySelector('.artifact-review-approve:not([hidden])') && !!document.querySelector('.av-current, .vc-chipface') && !!document.querySelector('.vc-status:not([hidden])')`, `${w}: the viewer shows its review`, 12000);
            const settle = async () => { let last = '', same = 0; for (let i = 0; i < 60 && same < 3; i++) { await ev(framesJs(1)); const now = await ev(`JSON.stringify([...document.querySelectorAll('.artifact-viewer-header, .vc-toolbar, .artifact-viewer-foot, .artifact-viewer-body')].map(e => { const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; }))`); same = now === last ? same + 1 : 0; last = now; } };
            await settle();
            const g = await ev(`(() => { const d = document.querySelector('.artifact-viewer-content'), q = s => d.querySelector(s), box = e => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height, w: b.width, mid: b.top + b.height / 2 }; }, shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
                const head = box(q('.artifact-viewer-header')), bar = box(q('.vc-toolbar')), foot = box(q('.artifact-viewer-foot')), body = box(q('.artifact-viewer-body'));
                return { head, bar, foot, above: Math.round(body.top - box(d).top), footH: Math.round(foot.h), title: box(q('.artifact-viewer-title')), toggle: box(q('.ac-toggle')), more: box(q('.artifact-viewer-more')), close: box(q('.artifact-viewer-close')),
                    toggleText: q('.ac-toggle').textContent, toggleCount: q('.ac-toggle').dataset.count, details: shown(q('.artifact-viewer-details')), shareBtn: shown(q('.artifact-share-button')), fullscreen: shown(q('.artifact-viewer-fullscreen')),
                    status: q('.vc-status').textContent, statusBox: box(q('.vc-status')), chip: q('.vc-chipface').textContent, chipBox: box(q('.vc-chipface')), seg: box(q('.vc-switch')), segShown: shown(q('.vc-switch')), headerState: shown(q('.artifact-viewer-chips .artifact-review-state')),
                    selectOpacity: getComputedStyle(q('.vc-version')).opacity, approveH: Math.round(q('.artifact-review-approve').getBoundingClientRect().height), vw: innerWidth, titleClip: q('.artifact-viewer-title').scrollWidth > q('.artifact-viewer-title').clientWidth }; })()`);
            await ev(`document.querySelectorAll('.toast, .toast-container, #toast-container').forEach(e => e.remove()); true`); // the stub's refused read-mark toast is not part of the header
            await shot('two-rows-' + w);
            assert.ok(g.head.h <= 52, `${w}: row one is about 48 px: ` + g.head.h);
            assert.ok(g.bar.h <= 42, `${w}: row two is about 38 px: ` + g.bar.h);
            assert.ok(g.above <= 96, `${w}: the two rows take at most 96 px above the file (the mock's are 86): ` + g.above);
            assert.ok(g.footH <= 48, `${w}: the bottom bar is about 44 px: ` + g.footH);
            assert.ok(g.approveH <= 40 && g.approveH >= 34, `${w}: Approve and Request changes are 36 px: ` + g.approveH);
            assert.ok(!g.details && !g.shareBtn && !g.fullscreen, `${w}: no Info, Share or Full screen button in the header: ` + JSON.stringify([g.details, g.shareBtn, g.fullscreen]));
            assert.ok(g.toggle.w <= 80 && g.toggle.h === 44 && g.toggleCount === '3' && /^Comments \(3\)$/.test(g.toggleText), `${w}: Comments is a small pill (a 44 px target around a 30 px pill) with its count (the text and aria-label stay 'Comments (3)'): ` + JSON.stringify([g.toggle.w, g.toggle.h, g.toggleCount, g.toggleText]));
            assert.ok(Math.abs(g.title.mid - g.toggle.mid) <= 6 && Math.abs(g.toggle.mid - g.more.mid) <= 6 && Math.abs(g.more.mid - g.close.mid) <= 6, `${w}: the name, Comments, ⋯ and × are one row: ` + JSON.stringify([g.title.mid, g.toggle.mid, g.more.mid, g.close.mid]));
            assert.ok(g.title.left < g.toggle.left && g.toggle.right <= g.more.left + 1 && g.more.right <= g.close.left + 1 && g.close.right <= g.vw, `${w}: they sit in that order inside the screen: ` + JSON.stringify(g));
            assert.ok(g.status === 'For review' && !g.headerState, `${w}: the status 'For review' is on row two, not under the name: ` + JSON.stringify([g.status, g.headerState]));
            assert.ok(g.chip === 'v3' && g.selectOpacity === '0', `${w}: the version is a 'v3' chip with the picker laid over it: ` + JSON.stringify([g.chip, g.selectOpacity]));
            assert.ok(g.segShown && Math.abs(g.seg.mid - g.statusBox.mid) <= 6 && Math.abs(g.chipBox.mid - g.statusBox.mid) <= 6 && g.statusBox.right <= g.chipBox.left + 1 && g.chipBox.right < g.seg.left && g.seg.h <= 30, `${w}: the status, the chip and File | Changes share row two: ` + JSON.stringify([g.statusBox, g.chipBox, g.seg]));
            // ⋯ holds Info and Share
            await ev(`document.querySelector('.artifact-viewer-more').click(); true`);
            await waitFor(`!document.querySelector('.artifact-viewer-menu').hidden`, `${w}: the menu opens`, 4000);
            await waitFor(`!!document.querySelector('.artifact-viewer-share-item') && !document.querySelector('.artifact-viewer-share-item').hidden`, `${w}: Share is offered in the menu for a local operator`, 6000);
            const items = await ev(`[...document.querySelectorAll('.artifact-viewer-menu .menu-item:not([hidden])')].filter(e => e.getClientRects().length).map(e => e.textContent.trim()).filter(t => /^(Info|Share|Full screen)$/.test(t))`);
            assert.deepEqual(items, ['Info', 'Share'], `${w}: ⋯ has Info and Share, and no Full screen: ` + JSON.stringify(items));
            await shot('two-rows-menu-' + w);
            await ev(`document.querySelector('.artifact-viewer-share-item').click(); true`);
            await waitFor(`(() => { const m = document.querySelector('.artifact-viewer-sharewrap .menu'); const b = m && m.getBoundingClientRect(); return !!m && !m.hidden && b.width > 100 && b.left >= 0 && b.right <= innerWidth && b.top > 40; })()`, `${w}: Share's own menu opens under the header, inside the screen`, 6000);
            await shot('two-rows-share-' + w);
            await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
            await ev(`document.querySelector('.artifact-viewer-more').click(); true`);
            await waitFor(`!document.querySelector('.artifact-viewer-menu').hidden`, `${w}: the menu opens again`, 4000);
            await ev(`document.querySelector('.artifact-viewer-info-item').click(); true`);
            await waitFor(`(() => { const p = document.querySelector('.artifact-viewer-readers'); return !!p && !p.hidden; })()`, `${w}: Info opens Details`, 4000);
            await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
        }
    } finally { await client.close(); }
    console.log('artifact_viewer_phone_two_rows_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
