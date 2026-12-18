// Copy text (task #27554, the Operator: "No easy way to copy the raw text in a preview"): a text file's whole raw text, the source and not the rendered page, goes on the clipboard
// with a short "Copied", from a copy icon (no words; its name and tooltip are "Copy text", the Operator) in both places a file is previewed:
// 1. the preview pane: a file tab's toolbar and an artifact tab's toolbar; a file too large to preview still copies all of it (the download route); a picture or a binary file has none;
// 2. the artifact viewer: the icon in the header on a computer, a Copy text item of ⋯ on a phone (as Info and Share); an artifact over the preview limit (artifact_preview_limit.js)
//    copies the whole file; a picture has neither.
// 1280 px and 390 px; on a phone each icon is a 44 x 44 target. Stubbed routes; the clipboard is recorded.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { H1, STUB } = require('./helpers/artifact_versions_stub');

const BIG = '4'.repeat(64), PIC = '5'.repeat(64), EMPTY = '6'.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const MOD = `(window.__coralStatic || '/static/')`;
    const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const stub = () => ev(`(() => { ${STUB}; const R = window.fetch; window.__copied = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: t => { window.__copied.push(t); return Promise.resolve(); } } });
        window.__md = '# Notes\\n\\nSome **bold** words and a [link](https://example.com).\\n';
        window.__big = Array.from({ length: 60000 }, (_, i) => 'line ' + i + ' of a long log file').join('\\n'); // about 1.6 MB
        window.__huge = 'x'.repeat(3 * 1024 * 1024 + 10) + '\\nthe end'; // over a 2 MB preview limit
        const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
        const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o) => { const url = String(u && u.url || u);
            if (/\\/api\\/sessions\\/live\\/[^/]+\\/files(\\?|$)/.test(url)) return json({ files: [], diff_mode: 'branch_point', is_git: false });
            if (/\\/file-content\\?/.test(url)) {
                const fp = decodeURIComponent((/filepath=([^&]*)/.exec(url) || [])[1] || '');
                if (/download=1/.test(url)) return Promise.resolve(new Response(fp === 'logs/big.log' ? window.__big : window.__md, { status: 200 }));
                if (fp === 'logs/big.log') return json({ error: 'File too large to preview' }, 413);
                if (fp === 'data.bin') return json({ filepath: fp, content: '', binary: true, error: 'data.bin is a binary file, so it cannot be previewed here. Download it to open it.' });
                return json({ filepath: fp, content: window.__md, working_directory: '/w' });
            }
            if (url.includes('/api/artifacts/${BIG}')) return Promise.resolve(new Response(window.__huge, { status: 200, headers: { 'content-type': 'text/plain', 'content-length': String(window.__huge.length) } }));
            if (url.includes('/api/artifacts/${EMPTY}')) return Promise.resolve(new Response('', { status: 200, headers: { 'content-type': 'text/plain', 'content-length': '0' } }));
            if (url.includes('/api/artifacts/${PIC}')) return Promise.resolve(new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }));
            return R(u, o); };
        return true; })()`);
    const lastCopied = () => ev(`window.__copied.length ? window.__copied[window.__copied.length - 1] : null`);
    const toast = () => waitFor(`[...document.querySelectorAll('#toast-host .toast')].some(t => /^Copied$/.test((t.querySelector('.toast-message') || t).textContent.trim()))`, 'the "Copied" notice', 5000);
    const COPY = `[...document.querySelectorAll('#preview-toolbar button')].find(b => b.getAttribute('aria-label') === 'Copy text')`;
    const icon = async (sel, w, mobile, what) => { // the button: an icon with no words, named and titled Copy text, shown, in the Tab order, 44 x 44 on a phone
        const b = await ev(`(() => { const b = ${sel}; if (!b) return null; const r = b.getBoundingClientRect(); return { name: b.getAttribute('aria-label'), title: b.title, words: b.textContent.replace(/content_copy|check/g, '').trim(), tab: b.tabIndex, w: Math.round(r.width), h: Math.round(r.height), inView: r.left >= 0 && r.right <= innerWidth, shown: b.checkVisibility() }; })()`);
        assert.ok(b, `${w}: ${what} has a Copy text icon`);
        assert.equal(b.name, 'Copy text', `${w}: ${what}: named Copy text`);
        assert.equal(b.title, 'Copy text', `${w}: ${what}: its tooltip says Copy text`);
        assert.equal(b.words, '', `${w}: ${what}: an icon, no words: ${JSON.stringify(b.words)}`);
        assert.ok(b.shown && b.inView && b.tab >= 0, `${w}: ${what}: shown and in the Tab order: ${JSON.stringify(b)}`);
        if (mobile) assert.ok(b.w >= 44 && b.h >= 44, `${w}: ${what}: a 44 x 44 target on a phone: ${b.w} x ${b.h}`);
    };
    const clearToasts = () => ev(`document.querySelectorAll('#toast-host .toast').forEach(t => t.remove()); window.__copied = []; true`);
    const shareItems = async () => {
        await ev(`document.querySelector('#preview-toolbar [aria-haspopup="menu"]').click(); true`);
        await waitFor(`(() => { const m = document.getElementById('preview-file-share-menu'); return !!m && !m.hidden && m.querySelectorAll('[role="menuitem"]').length > 0; })()`, 'the Share menu open', 5000);
        return ev(`[...document.querySelectorAll('#preview-file-share-menu [role="menuitem"]')].filter(e => !e.hidden).map(e => e.textContent.trim())`);
    };
    const closeMenu = () => ev(`(async () => { (await import(${MOD} + 'menu_button.js')).closeMenus(); return true; })()`);
    const openFile = async (fp, ready) => {
        await ev(`window.openFilePreview(${JSON.stringify(fp)}); true`);
        await waitFor(`!!document.querySelector('#preview-toolbar [aria-haspopup="menu"]') && document.querySelector('#preview-toolbar .preview-toolbar-path')?.textContent === ${JSON.stringify(fp)} && ${ready}`, fp + ' open', 8000);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev); await stub();
            await ev(`window.__m.add('ct-bot', 'A', 4, { sleeping: false }); true`);
            await waitFor(`(window.__qaState.liveSessions || []).some(s => s.name === 'ct-bot')`, `${w}: the agent`, 10000);
            await ev(`window.selectLiveSession('ct-bot', 'claude', 'ct-bot-id', 'local'); true`);
            await waitFor(`document.getElementById('terminal-header-label')?.textContent === 'ct-bot'`, `${w}: the agent's page`, 10000);
            if (mobile) await ev(`document.getElementById('popout-panel-toggle-btn')?.click(); true`).catch(() => {});
            await ev(`window.switchAgenticTab('files', 'top'); true`);

            // 1. a Markdown file: the toolbar's copy icon copies the Markdown source, not the rendered page
            await openFile('docs/notes.md', `!!document.querySelector('#preview-body .preview-pane-markdown')`);
            await icon(COPY, w, mobile, 'a text file\'s toolbar');
            await shot(`copy-text-file-${w}`);
            assert.ok(!(await shareItems()).includes('Copy text'), `${w}: Copy text is the icon, not a Share item`);
            await closeMenu();
            await clearToasts();
            await ev(`${COPY}.click(); true`);
            await toast();
            assert.equal(await lastCopied(), await ev(`window.__md`), `${w}: the file's raw Markdown is on the clipboard`);
            assert.equal(await ev(`${COPY}.querySelector('.material-icons').textContent`), 'check', `${w}: the icon is a check for a moment`);

            // a file too large to preview: Copy text still copies all of it
            await openFile('logs/big.log', `!!document.querySelector('#preview-body .preview-pane-error')`);
            await icon(COPY, w, mobile, 'a file too large to preview');
            await clearToasts();
            await ev(`${COPY}.click(); true`);
            await toast();
            assert.ok(await ev(`window.__copied[window.__copied.length - 1] === window.__big`), `${w}: the whole large file is copied (${await ev(`(window.__copied[window.__copied.length - 1] || '').length`)} of ${await ev(`window.__big.length`)} characters)`);

            // a picture and a binary file: no Copy text
            await openFile('img/shot.png', `true`);
            assert.equal(await ev(`!!${COPY}`), false, `${w}: a picture has no Copy text`);
            await openFile('data.bin', `!!document.querySelector('#preview-body .preview-pane-error')`);
            await waitFor(`!${COPY}`, 'no Copy text for a binary file', 3000);

            // 2. an artifact tab in the pane: a Copy text button in its toolbar, reachable by keyboard
            await ev(`import(${MOD} + 'preview_pane.js').then(m => { m.openArtifactTab('coral://artifacts/${H1}', { filename: 'release-plan.md', mediaType: 'text/markdown' }); return true; })`);
            await waitFor(`!!document.querySelector('#preview-body .preview-pane-markdown') && !!${COPY}`, 'the artifact tab with Copy text', 10000);
            await icon(COPY, w, mobile, 'an artifact tab\'s toolbar');
            await shot(`copy-text-artifact-tab-${w}`);
            await clearToasts();
            await ev(`(() => { const b = ${COPY}; b.focus(); b.click(); return true; })()`);
            await toast();
            assert.ok(/^# Release plan\n\nShip on Thursday\./.test(await lastCopied() || ''), `${w}: the artifact's raw Markdown is copied: ${JSON.stringify((await lastCopied() || '').slice(0, 40))}`);

            // an empty text file is still a text file (UI Reviewer, round 2): its Copy text is there and copies the empty text with "Copied"
            await ev(`import(${MOD} + 'preview_pane.js').then(m => { m.openArtifactTab('coral://artifacts/${EMPTY}', { filename: 'empty.txt', mediaType: 'text/plain' }); return true; })`);
            await waitFor(`document.querySelector('#preview-toolbar .preview-toolbar-path')?.textContent === 'empty.txt' && !!document.querySelector('#preview-body pre, #preview-body .preview-pane-code, #preview-body code')`, 'the empty artifact tab drawn', 10000);
            await waitFor(`!!${COPY}`, `${w}: an empty text file's artifact tab has Copy text`, 5000);
            await clearToasts(); await ev(`window.__copied = []; ${COPY}.click(); true`);
            await toast();
            assert.equal(await lastCopied(), '', `${w}: the empty text is copied`);

            // 3. the artifact viewer: the header's icon on a computer, ⋯ > Copy text on a phone
            await ev(`import(${MOD} + 'artifact_viewer.js').then(v => { v.openArtifactViewer('${H1}', { server: 'local', board: 'copy-team', filename: 'release-plan.md', mediaType: 'text/markdown' }); return true; })`);
            await waitFor(`!!document.querySelector('.artifact-viewer-markdown') && !document.querySelector('#artifact-viewer').dataset.contentPending`, 'the viewer drawn', 15000);
            const headIcon = `document.querySelector('.artifact-viewer-header .artifact-viewer-copytext')`, viewerItem = `document.querySelector('.artifact-viewer-copytext-item')`;
            const viewerCopy = mobile ? viewerItem : headIcon;
            await waitFor(`!!${headIcon} && !${headIcon}.hidden`, 'the viewer knows the file is text', 5000);
            if (mobile) {
                assert.equal(await ev(`${headIcon}.checkVisibility()`), false, `${w}: no header icon on a phone`);
                await ev(`document.querySelector('.artifact-viewer-more').click(); true`);
                await waitFor(`!document.querySelector('.artifact-viewer-menu').hidden`, 'the More actions menu', 3000);
                assert.ok(await ev(`${viewerItem}.checkVisibility() && ${viewerItem}.textContent.trim() === 'Copy text'`), `${w}: ⋯ has Copy text on a phone`);
                await shot(`copy-text-viewer-menu-${w}`);
            } else {
                await icon(headIcon, w, mobile, 'the viewer\'s header');
                await shot(`copy-text-viewer-${w}`);
                await ev(`document.querySelector('.artifact-viewer-more').click(); true`);
                await waitFor(`!document.querySelector('.artifact-viewer-menu').hidden`, 'the More actions menu', 3000);
                assert.equal(await ev(`${viewerItem}.checkVisibility()`), false, `${w}: on a computer ⋯ has no second Copy text`);
                await ev(`document.querySelector('.artifact-viewer-more').click(); true`);
            }
            await clearToasts();
            await ev(`${viewerCopy}.click(); true`);
            await toast();
            assert.ok(/^# Release plan\n\nShip on Thursday\./.test(await lastCopied() || ''), `${w}: the viewer copies the raw Markdown`);

            // an artifact over the preview limit: the viewer shows the limit note, and Copy text copies the whole file
            await ev(`import(${MOD} + 'state.js').then(({ state }) => { state.settings = { ...(state.settings || {}), artifact_preview_max_mb: 2 }; return true; })`);
            await ev(`import(${MOD} + 'artifact_viewer.js').then(v => { v.openArtifactViewer('${BIG}', { server: 'local', filename: 'huge.txt', mediaType: 'text/plain' }); return true; })`);
            await waitFor(`/Preview is limited to 2 MB/.test(document.querySelector('.artifact-viewer-body')?.textContent || '') && !${headIcon}.hidden`, 'the limit note and Copy text', 15000);
            await clearToasts();
            await ev(`${viewerCopy}.click(); true`);
            await toast();
            assert.ok(await ev(`window.__copied[window.__copied.length - 1] === window.__huge`), `${w}: the whole file over the preview limit is copied`);

            // an empty text file in the viewer: Copy text is offered (the header icon; the ⋯ item on a phone)
            await ev(`import(${MOD} + 'artifact_viewer.js').then(v => { v.openArtifactViewer('${EMPTY}', { server: 'local', filename: 'empty.txt', mediaType: 'text/plain' }); return true; })`);
            await waitFor(`!document.querySelector('#artifact-viewer').dataset.contentPending && !${headIcon}.hidden && !${viewerItem}.hidden`, `${w}: an empty text file in the viewer has Copy text`, 10000);

            // a picture in the viewer: no Copy text
            await ev(`import(${MOD} + 'artifact_viewer.js').then(v => { v.openArtifactViewer('${PIC}', { server: 'local', filename: 'shot.png', mediaType: 'image/png' }); return true; })`);
            await waitFor(`!!document.querySelector('.artifact-viewer-body .image-panes')`, 'the picture drawn', 15000); // a picture never reports a text (renderArtifact tells textKnown only after a text is read), so its pane: the <img> reads the bytes itself (the stub serves fetch only) and can be replaced by "Artifact unavailable"
            assert.equal(await ev(`${headIcon}.hidden && ${viewerItem}.hidden`), true, `${w}: a picture has no Copy text`);
            await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
        }
        console.log('PASS Copy text: the copy icon of a file tab, a too-large file, an artifact tab and the viewer (⋯ on a phone) copies the whole raw text with "Copied"; pictures and binary files have none; 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
