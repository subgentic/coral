// Task #23280 (Operator report): a .docx shared with an agent opened in the sidebar preview as gibberish, the zip's bytes drawn as text. Its media type
// (application/vnd.openxmlformats-officedocument.wordprocessingml.document) contains "xml", which the preview took for text. Binary is never drawn as text: a file we
// do not preview is a card with its name, its kind in words, its size and a Download link, decided by the type and by a look at the first KB (a NUL byte or invalid
// UTF-8), not by the name alone. Text still previews as text. In the sidebar preview tab at 1280 and the artifact viewer (the Inbox's file view and the artifacts
// list open it) at 1280 and on a 390 px phone. The served bytes are stubbed in the page; the document's content is invented.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const S = `(window.__coralStatic || '/static/')`;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
// [hex, file name, served Content-Type, declared media type, bytes ('zip' or a text)]
const FILES = [
    ['a'.repeat(64), 'Quarterly plan.docx', DOCX, DOCX, 'zip'], // the Operator's case
    ['b'.repeat(64), 'Quarterly plan copy.docx', 'text/plain', DOCX, 'zip'], // served as text (scoped inline content is): the bytes decide
    ['c'.repeat(64), 'upload', 'application/octet-stream', '', 'zip'], // no name, no type
    ['d'.repeat(64), 'notes.txt', 'text/plain', 'text/plain', 'Plain notes for the plan.'],
    ['e'.repeat(64), 'feed.xml', 'application/xml', 'application/xml', '<?xml version="1.0"?><feed><title>Plan feed</title></feed>'],
];
const BINARY = FILES.filter(f => f[4] === 'zip');
// This file's own preview is on screen (not the one before it): its card, its words, or (the bug) its bytes as text.
const shows = (host, f) => `(() => { const h = document.querySelector(${JSON.stringify(host)}); if (!h || h.querySelector('.inline-preview-loading')) return false; const c = h.querySelector('.inline-preview-artifact-fallback strong');
    return c ? c.textContent === ${JSON.stringify(f[1])} : h.textContent.includes(${JSON.stringify(f[4] === 'zip' ? 'word/document' : f[1] === 'notes.txt' ? 'Plain notes for the plan' : 'Plan feed')}); })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    // What a host shows for one file: the card, or the text drawn.
    const read = host => ev(`(() => { const h = document.querySelector(${JSON.stringify(host)}); if (!h) return null; const card = h.querySelector('.inline-preview-artifact-fallback'), a = card && card.querySelector('a[download]');
        const r = card && card.getBoundingClientRect();
        return { text: h.textContent, card: !!card, name: card ? card.querySelector('strong').textContent : '', kind: card ? card.querySelector('span').textContent : '', link: a ? { href: a.getAttribute('href'), shown: a.getClientRects().length > 0 } : null,
            inside: !card || (r.left >= -0.5 && r.right <= innerWidth + 0.5), hscroll: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
    const judge = (at, f, r) => {
        const [hex, name, , , bytes] = f;
        if (bytes === 'zip') {
            check(r && r.card, `${at} ${name}: a file card, not the bytes as text: ${JSON.stringify(r && r.text.slice(0, 120))}`);
            check(r && !/PK\u0003\u0004|word\/document\.xml|\u0000/.test(r.text), `${at} ${name}: none of the zip's bytes are drawn: ${JSON.stringify(r && r.text.slice(0, 120))}`);
            if (!r || !r.card) return;
            check(r.name === name, `${at} ${name}: the card names the file: ${r.name}`);
            check(/^(Word document|File) · 1\.5 KB$/.test(r.kind) && (name.endsWith('.docx') ? r.kind.startsWith('Word document') : r.kind.startsWith('File')), `${at} ${name}: its kind in words and its size: ${r.kind}`);
            check(!!r.link && r.link.shown && r.link.href.includes(hex), `${at} ${name}: a Download link to the file: ${JSON.stringify(r.link)}`);
            check(r.inside && !r.hscroll, `${at} ${name}: the card fits the window`);
        } else {
            const words = name === 'notes.txt' ? 'Plain notes for the plan' : 'Plan feed';
            check(r && !r.card && r.text.includes(words), `${at} ${name}: text still previews as text: ${JSON.stringify(r && r.text.slice(0, 120))}`);
        }
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const files = ${JSON.stringify(FILES)}, real = window.fetch.bind(window);
                // An invented .docx: a zip's local header, NUL bytes and the part names a Word file carries, 1.5 KB.
                const zip = () => { const b = new Uint8Array(1536); b.set([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00]); const t = new TextEncoder().encode('[Content_Types].xml word/document.xml'); b.set(t, 30); for (let i = 80; i < b.length; i++) b[i] = (i * 73 + 11) & 0xff; return b; };
                window.fetch = (u, o) => { const p = new URL(String(u), location.href).pathname, f = files.find(x => p === '/api/artifacts/' + x[0]);
                    if (!f) return real(u, o);
                    const body = f[4] === 'zip' ? zip() : new TextEncoder().encode(f[4]);
                    return Promise.resolve(new Response(body, { headers: { 'Content-Type': f[2], 'Content-Length': String(body.byteLength), 'Content-Disposition': 'inline; filename="' + f[1] + '"' } })); };
                return true; })()`);
            // The artifact viewer: what the Inbox's file view and the artifacts list open
            for (const f of FILES) {
                await ev(`(async () => { document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); const v = await import(${S} + 'artifact_viewer.js'); v.openArtifactViewer(${JSON.stringify(f[0])}, { filename: ${JSON.stringify(f[1])}, mediaType: ${JSON.stringify(f[3])}, sourceNamed: false }); return true; })()`);
                await waitFor(shows('#artifact-viewer', f), `${w} viewer ${f[1]}`, 10000);
                judge(`${w} viewer`, f, await read('#artifact-viewer'));
            }
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
            if (mobile) continue;
            // The sidebar preview tab beside an agent (the Operator's report)
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); window.PP = await import(${S} + 'preview_pane.js'); const { showView } = await import(${S} + 'utils.js');
                state.currentSession = { type: 'live', name: 'boss', session_id: 'boss-sid', agent_type: 'claude' }; showView('live-session-view'); window.PP.setPreviewSession('boss-sid'); return true; })()`);
            for (const f of FILES) {
                await ev(`window.PP.openArtifactTab('coral://artifacts/' + ${JSON.stringify(f[0])}, { name: ${JSON.stringify(f[1])}, mediaType: ${JSON.stringify(f[3])} }); true`);
                await waitFor(shows('#preview-body', f), `${w} sidebar ${f[1]}`, 10000);
                judge(`${w} sidebar`, f, await read('#preview-body'));
            }
        }
        assert.deepEqual(problems, [], 'binary artifacts:\n  ' + problems.join('\n  '));
        console.log(`PASS ${BINARY.length} binary files are cards with name, kind, size and Download, text still previews, in the sidebar at 1280 and the viewer at 1280 and 390`);
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
