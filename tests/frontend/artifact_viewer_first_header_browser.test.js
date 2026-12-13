// #26303: a new HTML viewer never paints a partly prepared toolbar.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');
const shot = require('./helpers/browser_shot');
const { STUB, HEX } = require('./helpers/comments_scale');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 918, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(STUB({ filename: 'two-versions.html', content: '<h1>A preview</h1>', mediaType: 'text/html', comments: [{ id: 1, parent_id: null, anchor: null, body: 'Please check the preview.', author: { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: '2026-12-13T12:00:00Z' }], draftsSupported: false }));
            await ev(`(() => {
                localStorage.setItem('coral-artifact-comments:text/html', 'open');
                localStorage.setItem('coral-artifact-fullscreen:text/html', 'true');
                const real = window.fetch;
                const rows = [1, 2].map(n => ({ digest: n === 2 ? '${HEX}' : 'd'.repeat(64), version: n, versions: 2, is_latest: n === 2, name: 'two-versions.html', media_type: 'text/html', at: '2026-12-13T12:00:00Z' }));
                window.fetch = async (u, o) => {
                    if (new URL(String(u), location.href).pathname === '/api/artifacts/${HEX}/versions') {
                        await new Promise(resolve => window.__releaseVersions = resolve);
                        return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
                    }
                    return real(u, o);
                };
                window.__headers = []; window.__watchHeader = true;
                function frame() {
                    const d = document.querySelector('#artifact-viewer'), h = d?.querySelector('.artifact-viewer-header');
                    if (h && !d.hidden) {
                        const visible = [...h.querySelectorAll('button')].filter(b => b.getClientRects().length && getComputedStyle(b).visibility === 'visible' && !b.closest('[hidden]'));
                        const tools = visible.filter(b => !b.closest('.artifact-viewer-titlewrap,.artifact-viewer-closewrap'));
                        if (tools.length) window.__headers.push({ versions: !!h.querySelector('.av-bar:not([hidden])'), height: Math.round(h.getBoundingClientRect().height), tools: tools.map(b => [b.getAttribute('aria-label') || b.textContent.trim(), Math.round(b.getBoundingClientRect().x), Math.round(b.getBoundingClientRect().y)].join(':')).join('|') });
                    }
                    if (window.__watchHeader) requestAnimationFrame(frame);
                }
                requestAnimationFrame(frame); return true;
            })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(m => m.openArtifactViewer('${HEX}', { filename: 'two-versions.html', mediaType: 'text/html' })); true`);
            await waitFor(`!!window.__releaseVersions && !!document.querySelector('.artifact-viewer-body iframe') && !document.querySelector('#artifact-viewer').hasAttribute('aria-busy')`, 'body appears while versions wait');
            await ev(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
            const early = await ev(`window.__headers`);
            await ev(`window.__releaseVersions(); true`);
            await waitFor(`!!document.querySelector('.av-current') && !document.querySelector('#artifact-viewer').classList.contains('av-toolbar-pending')`, 'final toolbar');
            await ev(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { window.__watchHeader = false; resolve(true); })))`);
            const frames = await ev(`window.__headers`);
            assert.ok(frames.length, `${width}: final toolbar is painted`);
            assert.deepEqual(early, [], `${width}: no partial toolbar before versions settle`);
            assert.ok(frames.every(f => f.versions && f.height === frames[0].height && f.tools === frames[0].tools), `${width}: first visible header is final: ${JSON.stringify(frames)}`);
            await shot(Page)('first-header-' + width);
        }
        console.log('PASS artifact viewer first visible toolbar is final, including delayed versions');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
