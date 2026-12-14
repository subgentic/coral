// A PDF opened from an agent's Files tab or its Browse tab shows its pages, not its source (task #26424, the Operator's screenshot: "%PDF-1.4 ... obj ... stream" in the preview). The
// preview frames the raw route's PDF (application/pdf inline, served here by CDP with the server's own headers); its diff shows Before and After; a browser with no PDF viewer, a file
// named .pdf that is not one say so in words with Download, and any other binary file shows the server's sentence; never the bytes as text. 1280 and 390. The routes are stubbed: no real files, Hub or ~/.coral.
const assert = require('node:assert/strict');
const { safePaused } = require('./helpers/paused');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const SID = '0b2f6c1e-3d4a-4b5c-8d6e-000000026424';
const NAME = 'claude-' + SID;
const PDF = '%PDF-1.4\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj\n3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 200 200]>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Fetch } = client;
    const MOD = `(window.__coralStatic || '/static/')`;
    const served = [];
    // The raw route as the server answers it (routes/sessions_files_content.go writeRawPDF): a PDF inline under its own policy; the base has no copy of a new file; a fake .pdf is refused.
    await Fetch.enable({ patterns: [{ urlPattern: '*raw=1*', requestStage: 'Request' }] });
    safePaused(client, e => {
        const u = e.request.url; served.push(u);
        if (/file-original/.test(u)) return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 404, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from('{"error":"File is new since the diff base"}').toString('base64') });
        if (/trap\.pdf/.test(u)) return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 400, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from('{"error":"this file is named .pdf but is not a PDF"}').toString('base64') });
        return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, body: Buffer.from(PDF).toString('base64'), responseHeaders: [
            { name: 'Content-Type', value: 'application/pdf' }, { name: 'X-Content-Type-Options', value: 'nosniff' }, { name: 'Cache-Control', value: 'no-store' },
            { name: 'Content-Disposition', value: 'inline; filename=SensiML_Invoice.pdf' }, { name: 'Content-Security-Policy', value: "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'" }] });
    });
    // The text routes: the Files list, the Browse tree, and the text read (as the base server answered a PDF: its bytes as text; a zip: binary, task #26424's server half).
    const stub = () => ev(`(() => { const R = window.fetch;
        const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o) => { const url = String(u && u.url || u);
            if (/raw=1/.test(url)) return R(u, o);
            if (/\\/api\\/sessions\\/live\\/[^/]+\\/files(\\?|$)/.test(url)) return json({ files: [{ filepath: 'docs/SensiML Invoice.pdf', status: '??', additions: 0, deletions: 0, recorded_at: '2026-12-14T07:00:00Z' }, { filepath: 'out/bundle.zip', status: '??', additions: 0, deletions: 0, recorded_at: '2026-12-14T06:00:00Z' }], diff_mode: 'branch' });
            if (/\\/search-files\\?/.test(url)) return json({ root: '/w', entries: [{ name: 'Flight Receipt.pdf', type: 'file', path: 'Flight Receipt.pdf' }, { name: 'notes.txt', type: 'file', path: 'notes.txt' }], has_more: false });
            if (/\\/file-(content|original)\\?/.test(url)) return /bundle\\.zip/.test(url) ? json({ filepath: 'out/bundle.zip', content: '', binary: true, error: 'bundle.zip is a binary file, so it cannot be previewed here. Download it to open it.', working_directory: '/w' }) : json({ filepath: 'x', content: ${JSON.stringify(PDF)}, working_directory: '/w' });
            return R(u, o); };
        return true; })()`);
    const pane = () => ev(`(() => { const b = document.getElementById('preview-body'); const f = b && b.querySelector('iframe.pdf-pane-doc');
        return { text: b ? b.textContent : '', frames: b ? [...b.querySelectorAll('iframe.pdf-pane-doc')].map(i => ({ src: i.getAttribute('src'), title: i.title, sandbox: i.hasAttribute('sandbox') })) : [],
            labels: b ? [...b.querySelectorAll('.pdf-pane .image-pane-label')].map(n => n.textContent) : [], notes: b ? [...b.querySelectorAll('.pdf-pane-note p')].map(n => n.textContent) : [],
            download: !!(b && b.querySelector('.pdf-pane-download')), edit: !!document.querySelector('#preview-toolbar [data-mode="edit"]'), path: (document.querySelector('#preview-toolbar .preview-toolbar-path') || {}).textContent }; })()`);
    const openPdf = async (fp, opts = {}) => {
        await ev(`(async () => (await import(${MOD} + 'preview_pane.js')).openPreviewTab(${JSON.stringify(fp)}, 0, ${JSON.stringify(opts)}))(); true`);
        await waitFor(`(document.querySelector('#preview-toolbar .preview-toolbar-path') || {}).textContent === ${JSON.stringify(fp)}`, `${fp} open`, 5000);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await stub();
            await ev(`(async () => { const st = (await import(${MOD} + 'state.js')).state; st.currentSession = { type: 'live', name: ${JSON.stringify(NAME)}, session_id: ${JSON.stringify(SID)} };
                const m = await import(${MOD} + 'changed_files.js'); await m.loadChangedFiles(${JSON.stringify(NAME)}, ${JSON.stringify(SID)}); return true; })()`);
            const pdfOn = await ev(`navigator.pdfViewerEnabled !== false`);

            // 1. From the Files tab: the row opens the preview, which frames the PDF from the raw route; no source text, no Edit.
            await ev(`[...document.querySelectorAll('#changed-files-list .file-item')].find(x => (x.dataset.filepath || '').endsWith('SensiML Invoice.pdf')).click(); true`);
            await waitFor(`(document.querySelector('#preview-toolbar .preview-toolbar-path') || {}).textContent === 'docs/SensiML Invoice.pdf'`, `${w}: the Files row opens the preview`, 5000);
            if (pdfOn) {
                await waitFor(`!!document.querySelector('iframe.pdf-pane-doc')`, `${w}: the PDF's pages in a frame`, 5000);
                let p = await pane();
                assert.equal(p.frames.length, 1, `${w}: one frame`);
                assert.match(p.frames[0].src, /\/file-content\?.*raw=1/, `${w}: from the raw route`);
                assert.equal(new URL(p.frames[0].src, BASE).searchParams.get('filepath'), 'docs/SensiML Invoice.pdf', `${w}: of this file`);
                assert.match(p.frames[0].title, /^(After: )?SensiML Invoice\.pdf$/, `${w}: the frame is named for a screen reader (a changed file opens in its diff: After): ${p.frames[0].title}`);
                assert.equal(p.frames[0].sandbox, false, `${w}: no sandbox attribute: a browser's PDF viewer draws nothing in a sandboxed frame (the response's own policy runs no script)`);
                const fit = await ev(`(() => { const cs = getComputedStyle(document.querySelector('iframe.pdf-pane-doc')); return { minH: parseFloat(cs.minHeight), width: cs.width, border: cs.borderTopWidth }; })()`);
                assert.ok(fit.minH >= 300 && fit.border === '0px', `${w}: the frame is sized to read pages (its lazy stylesheet applied; the harness draws the pane itself at 0 px): ${JSON.stringify(fit)}`);
                assert.ok(served.some(u => /SensiML/.test(new URL(u).searchParams.get('filepath') || '')), `${w}: the browser asked the raw route`);
            }
            let p = await pane();
            assert.ok(!/%PDF|endobj|stream/.test(p.text), `${w}: never the PDF's source as text: ${p.text.slice(0, 80)}`);
            assert.equal(p.edit, false, `${w}: a PDF has no Edit`);

            // 2. From the Browse tab: the tree's row opens the same preview.
            await ev(`(async () => { (await import(${MOD} + 'agentic_state.js')).switchAgenticTab?.('browse'); (await import(${MOD} + 'team_artifacts.js')).selectFilesSource('browse'); (await import(${MOD} + 'file_explorer.js')).showExplorer(); })(); true`);
            await waitFor(`!!document.querySelector('.explorer-item[data-path="Flight Receipt.pdf"]')`, `${w}: the Browse tree lists the PDF`, 5000);
            await ev(`document.querySelector('.explorer-item[data-path="Flight Receipt.pdf"]').click(); true`);
            await waitFor(`(document.querySelector('#preview-toolbar .preview-toolbar-path') || {}).textContent === 'Flight Receipt.pdf'`, `${w}: the Browse row opens the preview`, 5000);
            if (pdfOn) {
                await waitFor(`!!document.querySelector('iframe.pdf-pane-doc') && /Flight/.test(new URL(document.querySelector('iframe.pdf-pane-doc').src).searchParams.get('filepath'))`, `${w}: Browse's PDF in a frame`, 5000);
                assert.equal((await pane()).frames[0].title, 'Flight Receipt.pdf');
            }
            assert.ok(!/%PDF|endobj/.test((await pane()).text), `${w}: Browse never shows the source either`);

            // 3. Its diff: Before and After, each its own pane; a file new since the base says so instead of a frame.
            if (pdfOn) {
                await openPdf('docs/SensiML Invoice.pdf', { diff: true });
                await waitFor(`document.querySelectorAll('.pdf-pane').length === 2 && !!document.querySelector('iframe.pdf-pane-doc') && /New file/.test(document.getElementById('preview-body').textContent)`, `${w}: Before and After`, 5000);
                p = await pane();
                assert.deepEqual(p.labels, ['Before', 'After']);
                assert.deepEqual(p.notes, ['New file'], `${w}: the base has no copy`);
                assert.equal(p.frames.length, 1, `${w}: After is the PDF`);
                assert.ok(!/%PDF|endobj/.test(p.text), `${w}: a PDF's diff never shows its bytes`);
            }

            // 4. A browser with no PDF viewer (most phones): said in words, with Download; no frame.
            await ev(`Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, get: () => false }); true`);
            await ev(`(async () => (await import(${MOD} + 'preview_pane.js')).closeAllTabs())(); true`);
            await openPdf('Flight Receipt.pdf');
            await waitFor(`/no PDF viewer/.test((document.querySelector('.pdf-pane-note') || {}).textContent || '')`, `${w}: no viewer said`, 5000);
            p = await pane();
            assert.deepEqual(p.notes, ['This browser has no PDF viewer, so the pages are not shown here. Download the PDF to read it.']);
            assert.equal(p.frames.length, 0, `${w}: no frame`);
            assert.equal(p.download, true, `${w}: Download is offered`);
            assert.equal(await ev(`document.querySelector('.pdf-pane-download').getAttribute('aria-label')`), 'Download Flight Receipt.pdf');
            if (mobile) assert.ok(await ev(`parseFloat(getComputedStyle(document.querySelector('.pdf-pane-download')).minHeight) >= 44`), `${w}: a 44px target on a phone`);
            await ev(`delete navigator.pdfViewerEnabled; true`);

            // 5. A file named .pdf that is not one: refused by the raw route, said so; never framed or shown as text.
            if (pdfOn) {
                await openPdf('trap.pdf');
                await waitFor(`/not a PDF/.test((document.querySelector('.pdf-pane-note') || {}).textContent || '')`, `${w}: a fake PDF said`, 5000);
                p = await pane();
                assert.equal(p.frames.length, 0);
                assert.deepEqual(p.notes, ['This file is named .pdf but is not a PDF, so it is not shown.']);
            }

            // 6. Any other binary file (a zip): the server sends no bytes, only binary and its error sentence (routes fileContentJSON); the preview shows the sentence, never the bytes.
            await openPdf('out/bundle.zip');
            await waitFor(`/binary file/.test((document.querySelector('#preview-body .preview-pane-error') || {}).textContent || '')`, `${w}: a zip says it cannot be previewed`, 5000);
            assert.equal(await ev(`document.querySelector('#preview-body .preview-pane-error').textContent`), 'bundle.zip is a binary file, so it cannot be previewed here. Download it to open it.');
            assert.equal(await ev(`/PK|\\u0003/.test(document.getElementById('preview-body').textContent)`), false, `${w}: no bytes as text`);
            await ev(`(async () => (await import(${MOD} + 'preview_pane.js')).closeAllTabs())(); true`);
        }
        console.log('PASS file preview PDF: Files and Browse frame its pages from the raw route, its diff shows Before and After, no viewer / a fake PDF / a zip are said in words with Download, never the bytes, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
