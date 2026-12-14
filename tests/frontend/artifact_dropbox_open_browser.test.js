// Task #26181: a file the Operator's Dropbox backup holds has "Open in Dropbox" in its Share menu, opening the synced copy's own url (GET /api/dropbox/artifact/<id>'s dropbox_url) in a new tab.
// Task #26567: the folder is the one Dropbox named for Coral's app (coralhub2.0 here); when the hub could not learn it, the link is the Apps folder and the item says
// "Open the Coral folder inside Apps" under its name.
// It is the Operator's own view of the file, not a share: only on this computer's file for the local Operator; no item when the file is not in Dropbox or the answer is not a Dropbox url.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const BASE = require('./test_base').BASE;
const APPS = 'https://www.dropbox.com/home/Apps';
const URL_OK = 'https://www.dropbox.com/home/Apps/coralhub2.0/v1/a1b/a1b2c3d4e5f60718293a4b5c6d7e8f90/v3-33333333.md';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await ev(STUB);
        await ev(`(() => { const real = window.fetch; window.__state = { connected: true, dropbox_url: ${JSON.stringify(URL_OK)} }; window.__operator = true; window.__opened = []; window.__asked = 0;
            window.open = (...a) => { window.__opened.push(a); return null; };
            window.fetch = (u, o) => { const p = new URL(String(u), location.origin).pathname, json = x => Promise.resolve(new Response(JSON.stringify(x), { headers: { 'Content-Type': 'application/json' } }));
                if (p.endsWith('/reveal')) return window.__operator ? json({ local_operator: true, finder: true }) : Promise.resolve(new Response('', { status: 403 }));
                if (p === '/api/dropbox/status') return json({ connected: true });
                if (p === '/api/dropbox/artifact/${H3}') { window.__asked++; return json(window.__state); }
                return real(u, o); }; return true; })()`);
        const open = async () => {
            await ev(`(() => { const c = document.querySelector('.artifact-viewer-close'); if (c && !document.querySelector('#artifact-viewer')?.hidden) c.click(); return true; })()`);
            const asked = await ev(`window.__asked`);
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'release-plan.md', mediaType: 'text/markdown', server: 'local', sourceNamed: true })).then(() => true)`);
            await waitFor(`!!document.querySelector('#artifact-viewer') && !document.querySelector('#artifact-viewer').hidden && !document.querySelector('.artifact-viewer-reveal')?.hidden && window.__asked > ${asked}`, 'the viewer, its Share and the Dropbox read settle');
            await ev(framesJs(4));
        };
        const item = `document.querySelector('.artifact-viewer-dropbox-open')`;

        await open();
        await waitFor(`!${item}.hidden`, 'Open in Dropbox is offered for a file the backup holds');
        await ev(`document.querySelector('.artifact-viewer-share').click(); true`);
        await waitFor(`document.querySelector('.artifact-viewer-share').getAttribute('aria-expanded') === 'true'`, 'Share opens');
        assert.equal(await ev(`${item}.textContent.trim()`), 'Open in Dropbox');
        assert.equal(await ev(`${item}.getAttribute('role')`), 'menuitem');
        assert.equal(await ev(`${item}.getClientRects().length > 0`), true, 'the item shows in the open menu');
        await shot('open-in-dropbox-menu-1280');
        await ev(`${item}.click(); true`);
        await waitFor(`window.__opened.length === 1`, 'it opens once');
        assert.deepEqual(await ev(`window.__opened[0]`), [URL_OK, '_blank', 'noopener'], 'the synced copy, in a new tab, with no opener');

        assert.equal(await ev(`!!${item}.querySelector('.menu-item-hint')`), false, 'a file\'s own link needs no word on where to look');

        // the folder's name is not known: the Apps folder, and which folder to open in it
        await ev(`window.__state = { connected: true, dropbox_url: ${JSON.stringify(APPS)} }; window.__opened = []; true`); await open();
        await waitFor(`!${item}.hidden`, 'Open in Dropbox is still offered');
        await ev(`document.querySelector('.artifact-viewer-share').click(); true`);
        await waitFor(`document.querySelector('.artifact-viewer-share').getAttribute('aria-expanded') === 'true'`, 'Share opens again');
        const hint = await ev(`(() => { const h = ${item}.querySelector('.menu-item-hint'); if (!h) return null; const r = h.getBoundingClientRect(), m = ${item}.getBoundingClientRect(); return { text: h.textContent, shown: r.height > 0, inside: r.right <= m.right + 1 && r.bottom <= m.bottom + 1 }; })()`);
        assert.deepEqual(hint, { text: 'Open the Coral folder inside Apps', shown: true, inside: true }, 'the one line on where to look');
        assert.equal(await ev(`${item}.querySelector('.menu-item-text').firstChild.textContent`), 'Open in Dropbox');
        await shot('open-in-dropbox-apps-1280');
        await ev(`${item}.click(); true`);
        await waitFor(`window.__opened.length === 1`, 'it opens once');
        assert.deepEqual(await ev(`window.__opened[0]`), [APPS, '_blank', 'noopener'], 'the Apps folder, in a new tab');
        await ev(`window.__state = { connected: true, dropbox_url: ${JSON.stringify(URL_OK)} }; true`); await open();
        await waitFor(`!${item}.hidden`, 'offered for the file again');
        assert.equal(await ev(`!!${item}.querySelector('.menu-item-hint')`), false, 'the word goes with the Apps link');

        await ev(`window.__state = { connected: true, dropbox_url: null }; true`); await open();
        assert.equal(await ev(`${item}.hidden`), true, 'not in Dropbox: no item');
        await ev(`window.__state = { connected: true, dropbox_url: 'https://evil.example/x' }; true`); await open();
        assert.equal(await ev(`${item}.hidden`), true, 'only a Dropbox url is opened');
        await ev(`window.__state = { connected: true, dropbox_url: ${JSON.stringify(URL_OK)} }; window.__operator = false; true`);
        await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
        await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'release-plan.md', mediaType: 'text/markdown', server: 'local', sourceNamed: true })).then(() => true)`);
        await waitFor(`document.querySelector('.artifact-viewer-sharewrap')?.hidden === true`, 'not the local Operator: no Share at all');
        assert.equal(await ev(`${item}.hidden`), true, 'and no Open in Dropbox');
        console.log('PASS artifact_dropbox_open');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
