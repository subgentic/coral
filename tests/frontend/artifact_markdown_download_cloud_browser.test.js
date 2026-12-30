// Real-Chrome phone-viewport (390x844, touch) CDP test for Hub #30036 (task #30037):
// Strict artifact Markdown relative links /api/artifacts/<64-hex>[?v=2] in the Cloud viewer.
// Verifies end-to-end through openArtifactViewer -> renderArtifactText -> wireMarkdownDownloads -> downloadArtifact:
// 1. Named Cloud origin: exact /api/artifacts/<64-hex> and ?v=2 links become download buttons routing to the originating
//    computer with ?v=2 and saving once as inert application/octet-stream with stored Content-Disposition filename (never Markdown label).
// 2. Missing Content-Disposition filename, 503, and offline each show a visible error toast without saving.
// 3. Wrong computer path (/api/remote/<other>/api/artifacts/...) and 65-digit digest produce no buttons and no extra requests.
// 4. Unattributed (sourceNamed: false -> null origin), local origin, and local mode produce no download buttons.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { safePaused } = require('./helpers/paused');

const ORIGIN_SRV = '11111111-1111-4111-8111-111111111111';
const OTHER_SRV = '22222222-2222-4222-8222-222222222222';
const MD_HEX = '1'.repeat(64);
const APK_HEX = 'a'.repeat(64);
const PATCH_HEX = 'b'.repeat(64);
const NOCD_HEX = 'c'.repeat(64);
const ERR503_HEX = 'd'.repeat(64);
const OFFLINE_HEX = 'e'.repeat(64);
const WRONG_SRV_HEX = '9'.repeat(64);
const DIGEST_65 = 'f'.repeat(65);

const MD_BODY = [
    '# Mobile Release Notes',
    '',
    `- [Misleading APK Label](/api/artifacts/${APK_HEX})`,
    `- [Misleading Patch Label](/api/artifacts/${PATCH_HEX}?v=2)`,
    `- [No Filename](/api/artifacts/${NOCD_HEX})`,
    `- [Server 503](/api/artifacts/${ERR503_HEX})`,
    `- [Offline File](/api/artifacts/${OFFLINE_HEX})`,
    `- [Wrong Computer](/api/remote/${OTHER_SRV}/api/artifacts/${WRONG_SRV_HEX})`,
    `- [Digest 65](/api/artifacts/${DIGEST_65})`,
].join('\n');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Network, Fetch } = client;
    const S = `(window.__coralStatic || '/static/')`;
    let bootPayload = { mode: 'cloud' };

    try {
        await Page.enable(); await Network.enable(); await Network.setBypassServiceWorker({ bypass: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });

        await Fetch.enable({
            patterns: [
                { urlPattern: `${BASE}/`, resourceType: 'Document', requestStage: 'Response' },
                { urlPattern: `${BASE}/auth/session`, requestStage: 'Request' },
            ],
        });
        safePaused(client, async e => {
            if (e.request.url.endsWith('/auth/session')) {
                return Fetch.fulfillRequest({
                    requestId: e.requestId, responseCode: 200,
                    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
                    body: Buffer.from(JSON.stringify({ authenticated: true, email: 'owner@example.com', csrf: 'test-csrf' })).toString('base64'),
                });
            }
            if (bootPayload.mode === 'local' || e.responseStatusCode !== 200) return Fetch.continueRequest({ requestId: e.requestId });
            const { body, base64Encoded } = await Fetch.getResponseBody({ requestId: e.requestId });
            let html = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
            html = html.replace(/<script type="application\/json" id="coral-boot">[\s\S]*?<\/script>/, `<script type="application/json" id="coral-boot">${JSON.stringify(bootPayload)}</script>`);
            const headers = (e.responseHeaders || []).filter(h => !/^content-length$/i.test(h.name));
            return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(html).toString('base64') });
        });

        const loadPage = async (boot) => {
            bootPayload = boot;
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            if (boot.mode === 'cloud') await waitFor(`document.body.classList.contains('cloud-mode')`, 'cloud mode booted', 10000);
            else await waitFor(`!document.body.classList.contains('cloud-mode') && !!window.__coralStatic`, 'local mode booted', 10000);
            await ev(`(async () => {
                const { state } = await import(${S} + 'state.js');
                state.servers = [
                    { id: ${JSON.stringify(ORIGIN_SRV)}, label: 'OriginBox', owner: true, status: 'online', online: true, effective_mode: 'interact' },
                    { id: ${JSON.stringify(OTHER_SRV)}, label: 'OtherBox', owner: true, status: 'online', online: true, effective_mode: 'interact' },
                ];
                state.serversKnown = true;
                window.__dlFetches = [];
                window.__dlSaves = [];
                const origCreate = URL.createObjectURL.bind(URL);
                const origRevoke = URL.revokeObjectURL.bind(URL);
                const blobData = new Map();
                let seq = 0;
                URL.createObjectURL = (blob) => {
                    const u = 'blob:synthetic/' + (++seq);
                    blobData.set(u, blob);
                    return u;
                };
                URL.revokeObjectURL = (u) => { blobData.delete(u); };
                const origClick = HTMLAnchorElement.prototype.click;
                HTMLAnchorElement.prototype.click = function () {
                    if (this.href && this.href.startsWith('blob:synthetic/')) {
                        const blob = blobData.get(this.href);
                        const rec = { download: this.download, type: blob ? blob.type : '', text: '' };
                        window.__dlSaves.push(rec);
                        if (blob) blob.text().then(t => { rec.text = t; });
                        return;
                    }
                    return origClick.apply(this, arguments);
                };
                const origFetch = window.fetch.bind(window);
                window.fetch = (url, opts = {}) => {
                    const u = new URL(String(url), location.origin);
                    const p = u.pathname + u.search;
                    const m = u.pathname.match(/^(?:\\/api\\/remote\\/([^/]+))?\\/api\\/artifacts\\/([a-f0-9]{64})$/i);
                    if (m) {
                        const srv = m[1] || 'local';
                        const hex = m[2].toLowerCase();
                        if (hex === ${JSON.stringify(MD_HEX)}) {
                            return Promise.resolve(new Response(${JSON.stringify(MD_BODY)}, {
                                status: 200,
                                headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'inline; filename="release.md"' },
                            }));
                        }
                        window.__dlFetches.push({ srv, hex, path: p });
                        if (hex === ${JSON.stringify(APK_HEX)}) {
                            return Promise.resolve(new Response('APK-BYTES-01', {
                                status: 200,
                                headers: { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename="demo.apk"' },
                            }));
                        }
                        if (hex === ${JSON.stringify(PATCH_HEX)}) {
                            return Promise.resolve(new Response('PATCH-BYTES-02', {
                                status: 200,
                                headers: { 'Content-Type': 'text/x-diff', 'Content-Disposition': 'attachment; filename="demo.patch"' },
                            }));
                        }
                        if (hex === ${JSON.stringify(NOCD_HEX)}) {
                            return Promise.resolve(new Response('NO-NAME-BYTES', {
                                status: 200,
                                headers: { 'Content-Type': 'application/octet-stream' },
                            }));
                        }
                        if (hex === ${JSON.stringify(ERR503_HEX)}) {
                            return Promise.resolve(new Response('Service Unavailable', { status: 503 }));
                        }
                        if (hex === ${JSON.stringify(OFFLINE_HEX)}) {
                            return Promise.reject(new TypeError('Failed to fetch'));
                        }
                        return Promise.resolve(new Response('unexpected digest', { status: 404 }));
                    }
                    if (u.pathname.includes('/api/artifacts/' + ${JSON.stringify(MD_HEX)} + '/')) {
                        // Metadata sub-endpoints for the opened Markdown artifact itself (comments, versions, review, shares, readers, edit, opened)
                        return Promise.resolve(new Response(JSON.stringify({ comments: [], versions: [], readers: [], shares: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                    }
                    if (/\\/api\\/(?:remote\\/[^/]+\\/api\\/)?artifacts\\//.test(u.pathname)) {
                        // Any unexpected artifact fetch (e.g., 65-digit digest, wrong computer) is recorded
                        window.__dlFetches.push({ srv: 'unexpected', hex: '', path: p });
                        return Promise.resolve(new Response('not found', { status: 404 }));
                    }
                    return origFetch(url, opts);
                };
            })()`);
        };

        // ── 1. Cloud mode, named originating computer (390x844 touch) ──
        await loadPage({ mode: 'cloud' });
        await ev(`(async () => {
            const { openArtifactViewer } = await import(${S} + 'artifact_viewer.js');
            openArtifactViewer(${JSON.stringify(MD_HEX)}, { server: ${JSON.stringify(ORIGIN_SRV)}, filename: 'release.md', mediaType: 'text/markdown' });
        })()`);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-markdown a[role="button"]')`, 'markdown download buttons rendered', 8000);
        await waitFor(`document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown .blocked-link').length === 2`, 'rejected links turned into blocked-link spans', 8000);

        const initial = await ev(`(() => {
            const md = document.querySelector('#artifact-viewer .artifact-viewer-markdown');
            const btns = [...md.querySelectorAll('a[role="button"]')].map(a => ({
                text: a.textContent.trim(), hasHref: a.hasAttribute('href'), hasRaw: a.hasAttribute('data-file-ref-raw'), tabIndex: a.tabIndex,
            }));
            const blocked = [...md.querySelectorAll('.blocked-link')].map(s => s.textContent.trim());
            return { btns, blocked, fetches: window.__dlFetches.length };
        })()`);
        assert.equal(initial.btns.length, 5, '5 exact /api/artifacts/<64-hex> links wired as download buttons: ' + JSON.stringify(initial.btns));
        assert.ok(initial.btns.every(b => !b.hasHref && !b.hasRaw && b.tabIndex === 0), 'every button has no href, no data-file-ref-raw, and tabIndex=0');
        assert.equal(initial.blocked.length, 2, 'wrong computer path and 65-digit digest become blocked-link spans: ' + JSON.stringify(initial.blocked));
        assert.equal(initial.fetches, 0, 'opening markdown triggers zero download fetches');

        // Click APK (bare path) and Patch (?v=2) links
        await ev(`(() => {
            const btns = [...document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown a[role="button"]')];
            btns.find(b => b.textContent.includes('Misleading APK Label')).click();
            btns.find(b => b.textContent.includes('Misleading Patch Label')).click();
        })()`);
        await waitFor(`window.__dlSaves.length === 2 && window.__dlSaves.every(s => s.text.length > 0)`, 'APK and patch saved', 5000);

        const saved = await ev(`({ saves: window.__dlSaves.map(s => ({ ...s })), fetches: window.__dlFetches.map(f => ({ ...f })) })`);
        assert.deepEqual(saved.saves, [
            { download: 'demo.apk', type: 'application/octet-stream', text: 'APK-BYTES-01' },
            { download: 'demo.patch', type: 'application/octet-stream', text: 'PATCH-BYTES-02' },
        ], 'demo.apk and demo.patch saved once each with stored Content-Disposition filenames, inert octet-stream, exact bytes');
        assert.deepEqual(saved.fetches.map(f => f.path), [
            `/api/remote/${ORIGIN_SRV}/api/artifacts/${APK_HEX}?v=2`,
            `/api/remote/${ORIGIN_SRV}/api/artifacts/${PATCH_HEX}?v=2`,
        ], 'both downloads routed to originating computer with ?v=2');

        // Click missing Content-Disposition, 503, and offline links -> visible error toast each, zero additional saves
        const clickAndExpectToast = async (label, wantRe) => {
            await ev(`(() => {
                document.querySelectorAll('#toast-host .toast').forEach(t => t.remove());
                const btn = [...document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown a[role="button"]')].find(b => b.textContent.includes(${JSON.stringify(label)}));
                btn.click();
            })()`);
            await waitFor(`!!document.querySelector('#toast-host .toast.error')`, `error toast for ${label}`, 5000);
            const res = await ev(`({
                toast: document.querySelector('#toast-host .toast.error')?.textContent?.trim() || '',
                saves: window.__dlSaves.length,
            })`);
            assert.match(res.toast, wantRe, `error toast for ${label}: ${res.toast}`);
            assert.equal(res.saves, 2, `${label} must not trigger a save`);
        };
        await clickAndExpectToast('No Filename', /file name is unavailable/i);
        await clickAndExpectToast('Server 503', /503/);
        await clickAndExpectToast('Offline File', /Failed to fetch|Download failed/i);

        // Click blocked-link spans (wrong computer + 65-digit digest) -> zero extra fetches
        const fetchesBeforeBlocked = await ev(`window.__dlFetches.length`);
        assert.equal(fetchesBeforeBlocked, 5, 'exactly 5 download fetches total (2 ok + 3 error cases), all to originating computer');
        const allToOrigin = await ev(`window.__dlFetches.every(f => f.srv === ${JSON.stringify(ORIGIN_SRV)} && f.path.endsWith('?v=2'))`);
        assert.equal(allToOrigin, true, 'every single download fetch targeted originating computer with ?v=2');
        await ev(`document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown .blocked-link').forEach(el => el.click())`);
        const fetchesAfterBlocked = await ev(`window.__dlFetches.length`);
        assert.equal(fetchesAfterBlocked, fetchesBeforeBlocked, 'wrong computer path and 65-digit digest produced no extra requests');

        // ── 2. Unattributed / inferred source (sourceNamed: false -> origin=null) produces no download buttons ──
        await ev(`(async () => {
            const { openArtifactViewer } = await import(${S} + 'artifact_viewer.js');
            openArtifactViewer(${JSON.stringify(MD_HEX)}, { server: ${JSON.stringify(ORIGIN_SRV)}, sourceNamed: false, filename: 'release.md', mediaType: 'text/markdown' });
        })()`);
        await waitFor(`document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown .blocked-link').length === 7`, 'unattributed source leaves all 7 links blocked', 8000);
        const unattrBtns = await ev(`document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown a[role="button"]').length`);
        assert.equal(unattrBtns, 0, 'sourceNamed: false (null origin) produces zero download buttons');

        // ── 3. Local server in Cloud mode produces no download buttons ──
        await ev(`(async () => {
            const { openArtifactViewer } = await import(${S} + 'artifact_viewer.js');
            openArtifactViewer(${JSON.stringify(MD_HEX)}, { server: 'local', filename: 'release.md', mediaType: 'text/markdown' });
        })()`);
        await waitFor(`document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown .blocked-link').length === 7`, 'local server in cloud mode leaves all 7 links blocked', 8000);
        const localSrvBtns = await ev(`document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown a[role="button"]').length`);
        assert.equal(localSrvBtns, 0, 'local server in cloud mode produces zero download buttons');

        // ── 4. Local mode (off Hub) produces no cloud download buttons ──
        await loadPage({ mode: 'local' });
        await ev(`(async () => {
            const { openArtifactViewer } = await import(${S} + 'artifact_viewer.js');
            openArtifactViewer(${JSON.stringify(MD_HEX)}, { server: ${JSON.stringify(ORIGIN_SRV)}, filename: 'release.md', mediaType: 'text/markdown' });
        })()`);
        await waitFor(`document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown .blocked-link').length === 7`, 'local mode leaves all 7 relative links blocked', 8000);
        const offHubBtns = await ev(`document.querySelectorAll('#artifact-viewer .artifact-viewer-markdown a[role="button"]').length`);
        assert.equal(offHubBtns, 0, 'local mode (off Hub) produces zero cloud download buttons');

        console.log('PASS artifact_markdown_download_cloud_browser');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
