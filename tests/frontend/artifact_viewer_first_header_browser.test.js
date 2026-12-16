// #26303: a new HTML viewer never paints a partly prepared toolbar, including Needs you review actions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');
const shot = require('./helpers/browser_shot');
const { STUB, HEX } = require('./helpers/comments_scale');
const { guardSettings } = require('./helpers/settings_guard');
const { seedNeedsFile } = require('./helpers/first_header_needs_fixture');
const { removeBoards, killSessions } = require('./helpers/board_cleanup');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const needsFile = {}, requests = new Map(), timings = [];
    const guard = await guardSettings();
    let activeCase = null;
    await client.Network.enable();
    client.Network.requestWillBeSent(e => { if (activeCase) requests.set(e.requestId, { case: activeCase, url: e.request.url, type: e.type, start: e.timestamp }); });
    client.Network.loadingFinished(e => { const r = requests.get(e.requestId); if (r) { timings.push({ ...r, ms: Math.round((e.timestamp - r.start) * 1000) }); requests.delete(e.requestId); } });
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, delayed] of [[844,'versions-cap'], [390,'versions-known-cap'], [844,'versions-known-cap'], ...[1280, 918, 390].flatMap(w => [[w, 'versions'], [w, 'drafts'], [w, 'needs-review'], [w, 'versions-cap'], [w, 'review-cap'], [w, 'share-cap']])]) {
            const phone = width === 390 || width === 844;
            const known = delayed === 'versions-known-cap';
            const needs = delayed === 'needs-review' || delayed === 'review-cap';
            const cappedCase = delayed.endsWith('-cap');
            const slot = delayed === 'review-cap' ? '.artifact-viewer-actions' : delayed === 'share-cap' ? '.artifact-viewer-sharewrap' : '.av-bar';
            await Emulation.setDeviceMetricsOverride({ width, height: width === 844 ? 390 : 844, deviceScaleFactor: 1, mobile: phone });
            await Emulation.setTouchEmulationEnabled({ enabled: phone });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install(); await coralReady(ev);
            if (needs) {
                if (!needsFile.hex) {
                    const html = process.env.CORAL_FIRST_HEADER_SAMPLE ? fs.readFileSync(path.resolve(__dirname, '../..', process.env.CORAL_FIRST_HEADER_SAMPLE), 'utf8') : '<!doctype html><h1>Needs you preview</h1>';
                    await seedNeedsFile(ev, html, needsFile);
                    console.log('PROFILE isolated HTML bytes ' + Buffer.byteLength(html));
                }
                await ev(`localStorage.setItem('coral-inbox-group-mode','none');window.switchNavTab('hub-inbox');true`);
                await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
                await ev(`import((window.__coralStatic||'/static/')+'inbox_reviews.js').then(m=>m.refreshReviews(true)).then(()=>true)`);
                await waitFor(`[...document.querySelectorAll('.inbox-needs-results .nl-row')].some(r=>r.textContent.includes(${JSON.stringify(needsFile.name)}))`, 'real file in Needs you');
            } else {
                await ev(STUB({ filename: 'two-versions.html', content: '<h1>A preview</h1>', mediaType: 'text/html', comments: [{ id: 1, parent_id: null, anchor: null, body: 'Please check the preview.', author: { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: '2026-12-13T12:00:00Z' }], draftsSupported: delayed === 'drafts' }));
            }
            const hex = needs ? needsFile.hex : HEX;
            await ev(`(() => {
                localStorage.setItem('coral-artifact-comments:text/html', 'open');
                localStorage.setItem('coral-artifact-fullscreen:text/html', 'true');
                const real = window.fetch;
                const rows = [1, 2].map(n => ({ digest: n === 2 ? '${HEX}' : 'd'.repeat(64), version: n, versions: 2, is_latest: n === 2, name: 'two-versions.html', media_type: 'text/html', at: '2026-12-13T12:00:00Z' }));
                window.fetch = async (u, o) => {
                    const parsed = new URL(String(u), location.href);
                    if (${needs} && parsed.pathname === '/api/team-artifacts' && parsed.searchParams.get('digest') === '${hex}' && !window.__heldReview) {
                        window.__heldReview = true;
                        const response = await real(u, o); // measure real HTTP separately from the intentional delivery gate
                        await new Promise(resolve => window.__releaseMetadata = resolve);
                        return response;
                    }
                    if ('${delayed}' === 'share-cap' && parsed.pathname === '/api/artifacts/${HEX}/reveal') {
                        await new Promise(resolve => window.__releaseMetadata = resolve);
                        return new Response(JSON.stringify({local_operator:true,finder:true}), {headers:{'Content-Type':'application/json'}});
                    }
                    if (!${needs} && parsed.pathname === '/api/artifacts/${HEX}/versions') {
                        if ('${delayed}'.startsWith('versions')) await new Promise(resolve => window.__releaseMetadata = resolve);
                        return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
                    }
                    if ('${delayed}' === 'drafts' && parsed.pathname === '/api/artifacts/${HEX}/review-drafts') await new Promise(resolve => window.__releaseMetadata = resolve);
                    return real(u, o);
                };
                window.__headers = []; window.__watchHeader = true; window.__openAt = performance.now();
                function frame() {
                    const d = document.querySelector('#artifact-viewer'), h = d?.querySelector('.artifact-viewer-header');
                    if (h && !d.hidden) {
                        const visible = [...h.querySelectorAll('button')].filter(b => b.getClientRects().length && getComputedStyle(b).visibility === 'visible' && !b.closest('[hidden]'));
                        const tools = visible.filter(b => !b.closest('.artifact-viewer-titlewrap,.artifact-viewer-closewrap'));
                        if (tools.length) window.__headers.push({ versions: !!h.querySelector('.av-bar:not([hidden])'), review: ['.artifact-review-approve', '.artifact-review-changes'].every(sel => { const b = d.querySelector(sel); return b && b.getClientRects().length && getComputedStyle(b).visibility === 'visible' && !b.closest('[hidden]') && !b.disabled; }), at: Math.round(performance.now() - window.__openAt), height: Math.round(h.getBoundingClientRect().height), tools: tools.map(b => [b.getAttribute('aria-label') || b.textContent.trim(), Math.round(b.getBoundingClientRect().x), Math.round(b.getBoundingClientRect().y)].join(':')).join('|') });
                    }
                    if (window.__watchHeader) requestAnimationFrame(frame); // raf-ok: observe each painted toolbar frame, not a condition wait
                }
                requestAnimationFrame(frame); return true; // raf-ok: start the first-paint recorder before the viewer opens
            })()`);
            activeCase = `${width}-${delayed}`;
            if (needs) await ev(`(()=>{const row=[...document.querySelectorAll('.inbox-needs-results .nl-row')].find(r=>r.textContent.includes(${JSON.stringify(needsFile.name)}));row.querySelector('.nl-file-open').click();return true;})()`);
            else await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(m => m.openArtifactViewer('${HEX}', { filename: 'two-versions.html', mediaType: 'text/html', knownVersions: ${known} })); true`);
            await waitFor(`!!window.__releaseMetadata && !!document.querySelector('.artifact-viewer-body iframe') && (${JSON.stringify(delayed)} === 'drafts' ? !!document.querySelector('.av-opening-wait') : !document.querySelector('#artifact-viewer').hasAttribute('aria-busy'))`, 'opening frame while metadata waits');
            await ev(framesJs(2));
            const early = await ev(`window.__headers`);
            if (cappedCase) {
                assert.equal(await ev(`!!document.querySelector('.artifact-viewer-close').getClientRects().length && !!document.querySelector('#artifact-viewer-title').textContent`), true, 'Close and filename remain usable');
                await waitFor(`!document.querySelector('#artifact-viewer').classList.contains('av-toolbar-pending')`, 'toolbar settle cap', 4500);
                const capped = await ev(`({at: performance.now()-window.__openAt, disabled: document.querySelector(${JSON.stringify(slot+' .av-toolbar-placeholder')})?.disabled, more: !!document.querySelector('.artifact-viewer-more').getClientRects().length})`);
                assert.ok(capped.at >= 2800 && capped.at < 4400, 'toolbar appears around three seconds: '+JSON.stringify(capped));
                if (known) {
                    assert.ok(await ev(`document.querySelector('.av-bar').getClientRects().length`), 'reserve the known version strip');
                } else if (phone && delayed !== 'share-cap') {
                    assert.equal(await ev(`document.querySelector(${JSON.stringify(slot)}).getClientRects().length`), 0, 'phone header keeps the hidden ' + delayed + ' slot out of layout');
                }
                assert.ok(capped.disabled && capped.more, 'pending '+delayed+' is disabled while More is usable');
            }
            await ev(`window.__releaseMetadata(); true`);
            await waitFor(`!!document.querySelector('.av-current') && !document.querySelector('#artifact-viewer').classList.contains('av-toolbar-pending')`, 'final toolbar');
            await ev(framesJs(2));
            await ev(`window.__watchHeader = false; true`);
            const frames = await ev(`window.__headers`);
            assert.ok(frames.length, `${width}: final toolbar is painted`);
            assert.deepEqual(early, [], `${width}: no partial toolbar while ${delayed} waits`);
            if (!cappedCase) assert.ok(frames.every(f => f.versions && f.height === frames[0].height && f.tools === frames[0].tools), `${width}: first visible header is final: ${JSON.stringify(frames)}`);
            if (known) assert.ok(frames.every(f => f.height === frames[0].height), `${width}: stable version header heights ${[...new Set(frames.map(f => f.height))]}`);
            if (delayed === 'versions-cap') assert.equal(await ev(`!!document.querySelector('.av-current') && !document.querySelector('.av-bar [disabled]')`), true, 'late versions replace disabled slot');
            if (cappedCase) await waitFor(`!document.querySelector(${JSON.stringify(slot)}).hasAttribute('data-toolbar-slot') && !document.querySelector(${JSON.stringify(slot+' .av-toolbar-placeholder')})`, 'late result clears loading slot and reserved width');
            if (delayed === 'share-cap') assert.equal(await ev(`document.querySelector('.artifact-viewer-sharewrap').hidden`), false, 'late sharing capability enables Share');
            if (needs) {
                if (!cappedCase) assert.ok(frames.every(f => f.review), `${width}: Needs you's first settled toolbar has enabled Approve and Request changes`);
                console.log('PROFILE ' + JSON.stringify({ case: activeCase, firstToolbarMs: frames[0].at, deliberatelyHeldReview: true, requests: timings.filter(t => t.case === activeCase).map(({ url, type, ms }) => ({ url, type, ms })) }));
            } else assert.equal(await ev(`document.querySelector('#artifact-viewer').classList.contains('av-draft-document')`), delayed === 'drafts', `${width}: final draft layout is known`);
            activeCase = null;
            await shot(Page)('first-header-' + delayed + '-' + width);
        }
        if (process.env.CORAL_HEADER_TIMINGS_OUT) fs.writeFileSync(process.env.CORAL_HEADER_TIMINGS_OUT, JSON.stringify(timings, null, 2));
        console.log('PASS first visible toolbar is final, including real Needs you review actions');
    } finally {
        await killSessions(ev, [{ id: needsFile.sid, name: needsFile.sessionName, type: 'terminal' }]);
        await removeBoards(ev, [needsFile.team]);
        await guard.restore();
        await client.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
