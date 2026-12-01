// Task #23285 (follow-up to task #23280): a .docx opened in the preview shows its words. The server reads the paragraphs of word/document.xml (GET /api/artifacts/<digest>/docx-text)
// and the preview shows them as plain text above the file card, which keeps its Download link. Text only: markup typed in the document is shown as typed, never drawn; a link in it is
// not a link. A zip that is not a Word document keeps the card alone. In the artifact viewer (the Inbox's file view and the artifacts list open it) at 1280 and on a 390 px phone, and
// in the sidebar preview tab at 1280. Real isolated server: a terminal agent uploads the files; the documents are invented, built here as zips.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const S = `(window.__coralStatic || '/static/')`;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const NOTE = 'Only the text is shown here. Download the file to see its layout, pictures and tables.';

// A stored (uncompressed) zip, enough for archive/zip: local headers, the central directory and its end.
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(parts) {
    const local = [], central = []; let offset = 0;
    for (const [name, text] of parts) {
        const n = Buffer.from(name), d = Buffer.from(text), crc = crc32(d);
        const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
        const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
        local.push(h, n, d); central.push(c, n); offset += 30 + n.length + d.length;
    }
    const cd = Buffer.concat(central), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(parts.length, 8); end.writeUInt16LE(parts.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...local, cd, end]);
}
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = t => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const WORDS = ['Quarterly plan', 'Ship the reef view by Friday, then ask the team for notes on the first week of use and fold them into the next plan.', '', 'Owner\tSam & Lee', '<b>not bold</b> <a href="http://example.invalid">not a link</a>'];
const DOC = zip([
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${para('Quarterly plan')}${para(WORDS[1])}<w:p/>`
        + `<w:p><w:r><w:t>Owner</w:t><w:tab/><w:t>Sam &amp; Lee</w:t></w:r></w:p>${para('&lt;b&gt;not bold&lt;/b&gt; &lt;a href="http://example.invalid"&gt;not a link&lt;/a&gt;')}</w:body></w:document>`],
]);
const ARCHIVE = zip([['notes/readme.txt', 'Plain notes for the plan.'], ['notes/data.bin', '\u0000\u0001\u0002 binary']]);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    let sid = null, name = null;
    // What a host shows: the text block (its paragraphs, whether anything in it is an element other than a <p>), the card, and where they sit.
    const read = host => ev(`(() => { const h = document.querySelector(${JSON.stringify(host)}); if (!h) return null; const doc = h.querySelector('.docx-text'), card = h.querySelector('.inline-preview-artifact-fallback');
        const a = card && card.querySelector('a[download]'), dr = doc && doc.getBoundingClientRect(), cr = card && card.getBoundingClientRect();
        return { doc: doc ? [...doc.children].map(p => p.textContent) : null, markup: doc ? doc.querySelectorAll(':scope > :not(p), p *').length : 0, before: !!doc && !!card && doc.nextElementSibling === card,
            note: card ? (card.querySelector('p') || {}).textContent : '', card: !!card, link: !!a && a.getClientRects().length > 0, wraps: doc ? getComputedStyle(doc).whiteSpace : '',
            inside: (!dr || (dr.left >= -0.5 && dr.right <= innerWidth + 0.5)) && (!cr || (cr.left >= -0.5 && cr.right <= innerWidth + 0.5)), hscroll: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
    const shown = host => `(() => { const h = document.querySelector(${JSON.stringify(host)}); return !!h && !!h.querySelector('.docx-text'); })()`;
    const cardOnly = host => `(() => { const h = document.querySelector(${JSON.stringify(host)}); return !!h && !!h.querySelector('.inline-preview-artifact-fallback') && !h.querySelector('.inline-preview-loading'); })()`;
    const judgeDoc = (at, r) => {
        check(r && r.doc, `${at}: the document's words show above its card: ${JSON.stringify(r)}`);
        if (!r || !r.doc) return;
        check(JSON.stringify(r.doc) === JSON.stringify(WORDS), `${at}: its paragraphs, a blank line and a tab kept: ${JSON.stringify(r.doc)}`);
        check(r.markup === 0, `${at}: plain text only: markup typed in the document is shown as typed, not drawn (${r.markup} elements)`);
        check(r.before && r.card && r.link, `${at}: the card with its Download link stays, below the text`);
        check(r.note === NOTE, `${at}: the card says only the text is shown: ${r.note}`);
        check(r.wraps === 'pre-wrap' && r.inside && !r.hscroll, `${at}: the text wraps inside the window: ${JSON.stringify([r.wraps, r.inside, r.hscroll])}`);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        const launch = await ev(`fetch('/api/sessions/launch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ working_dir: ${JSON.stringify(os.tmpdir())}, agent_type: 'terminal', display_name: 'Docx QA' }) }).then(r => r.json())`);
        sid = launch.session_id; name = launch.session_name || launch.name;
        const upload = (file, type, bytes) => ev(`fetch('/api/agent/artifacts?session_id=${sid}', { method: 'POST', headers: { 'X-Artifact-Name': ${JSON.stringify(file)}, 'X-Artifact-Media-Type': ${JSON.stringify(type)} },
            body: Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}), c => c.charCodeAt(0)) }).then(async r => ({ status: r.status, body: await r.json() }))`);
        const docUp = await upload('Quarterly plan.docx', DOCX, DOC), zipUp = await upload('notes.zip', 'application/zip', ARCHIVE);
        assert.ok(docUp.status === 201 && zipUp.status === 201, 'the agent uploads the files: ' + JSON.stringify([docUp, zipUp]).slice(0, 300));
        const files = [[String(docUp.body.uri).split('/').pop(), 'Quarterly plan.docx', DOCX], [String(zipUp.body.uri).split('/').pop(), 'notes.zip', 'application/zip']];

        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            // The artifact viewer: what the Inbox's file view and the artifacts list open
            for (const [hex, file, type] of files) {
                await ev(`(async () => { document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); const v = await import(${S} + 'artifact_viewer.js'); v.openArtifactViewer(${JSON.stringify(hex)}, { filename: ${JSON.stringify(file)}, mediaType: ${JSON.stringify(type)}, sourceNamed: false }); return true; })()`);
                if (type === DOCX) {
                    await waitFor(shown('#artifact-viewer'), `${w} viewer: the document's words`, 10000).catch(() => {});
                    judgeDoc(`${w} viewer`, await read('#artifact-viewer'));
                    await shot(`docx-text-viewer-${w}`);
                } else {
                    await waitFor(cardOnly('#artifact-viewer'), `${w} viewer: the zip's card`, 10000);
                    const r = await read('#artifact-viewer');
                    check(r && r.card && r.doc === null, `${w} viewer ${file}: a zip that is not a Word document keeps the card alone: ${JSON.stringify(r)}`);
                }
            }
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
            if (mobile) continue;
            // The sidebar preview tab beside an agent (where the Operator saw the bytes in task #23280)
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); window.PP = await import(${S} + 'preview_pane.js'); const { showView } = await import(${S} + 'utils.js');
                state.currentSession = { type: 'live', name: 'boss', session_id: 'boss-sid', agent_type: 'claude' }; showView('live-session-view'); window.PP.setPreviewSession('boss-sid'); return true; })()`);
            await ev(`window.PP.openArtifactTab('coral://artifacts/' + ${JSON.stringify(files[0][0])}, { name: ${JSON.stringify(files[0][1])}, mediaType: ${JSON.stringify(DOCX)} }); true`);
            await waitFor(shown('#preview-body'), `${w} sidebar: the document's words`, 10000).catch(() => {});
            judgeDoc(`${w} sidebar`, await read('#preview-body'));
            await shot(`docx-text-sidebar-${w}`);
        }
        assert.deepEqual(problems, [], 'docx text:\n  ' + problems.join('\n  '));
        console.log('PASS a .docx shows its words as plain text above its card in the viewer at 1280 and 390 and the sidebar at 1280; a plain zip keeps the card alone');
    } finally {
        if (sid) await ev(`fetch('/api/sessions/live/${encodeURIComponent(name)}/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: '${sid}' }) }).then(r => r.status)`).catch(() => {});
        try { await client.close(); } catch (e) {}
    }
})().catch(e => { console.error(e); process.exit(1); });
