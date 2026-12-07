// The page's Tab trap (modal_chrome.js) on a browser without Element.prototype.checkVisibility (Safari before 17.4, task #24827): the trap's visibility test called it unguarded and threw inside the
// Tab handler, so Tab was not held inside any dialog. Here the method is deleted before the page loads and the artifact viewer is opened: Tab from outside must land in the viewer, on a control
// the trap knows (Close or the first one drawn), and the next Tab must stay inside it. Isolated dev server through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const HEX = 'b'.repeat(64);
    const tab = async () => { for (const type of ['keyDown', 'keyUp']) await Input.dispatchKeyEvent({ type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); };
    const inViewer = () => ev(`!!document.activeElement?.closest('.artifact-viewer')`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: 'delete Element.prototype.checkVisibility;' });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        assert.equal(await ev(`typeof Element.prototype.checkVisibility`), 'undefined', 'the browser under test has no checkVisibility');
        await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(m => m.openArtifactViewer('${HEX}', {})); true`);
        await waitFor(`!!document.querySelector('.artifact-viewer') && !document.querySelector('.artifact-viewer').hidden && !document.querySelector('.artifact-viewer').hasAttribute('aria-busy')`, 'the viewer is open and settled', 10000);
        await ev(`document.activeElement?.blur(); true`);
        await tab();
        assert.ok(await inViewer(), 'Tab from outside lands in the viewer (the handler did not throw)');
        for (let i = 0; i < 8; i++) { await tab(); assert.ok(await inViewer(), `Tab ${i + 2} stays inside the viewer`); }
        console.log('PASS Tab is trapped in the viewer without checkVisibility');
    } finally {
        await client.close().catch(() => {});
    }
})().catch(e => { console.error(e); process.exit(1); });
