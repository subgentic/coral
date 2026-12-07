// The page's Tab trap (modal_chrome.js) and a dialog that keeps controls hidden while it opens (task #24799, the v2.1.30 gate's a11y_pass_149 red): the artifact viewer lays out its
// header controls with visibility: hidden until its file arrives. Tab went to the first of them, which cannot take the focus, and the focus was left on <body>. Now a hidden control is no
// stop: Tab reaches Close, the one control shown. The file's read is held back so the opening is slow on any machine. Isolated dev server through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const HEX = 'b'.repeat(64);
    const tab = async () => { for (const type of ['keyDown', 'keyUp']) await Input.dispatchKeyEvent({ type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(() => { const real = window.fetch; window.fetch = (u, o) => String(u).includes('${HEX}') ? new Promise(r => setTimeout(r, 4000)).then(() => real(u, o)) : real(u, o); })(); true`); // sleep-ok: the file's read is held back in the page so the opening stays slow; the test waits on conditions
        await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(m => m.openArtifactViewer('${HEX}', {})); true`);
        await waitFor(`document.querySelector('.artifact-viewer')?.classList.contains('av-opening-wait')`, 'the slow opening shows the viewer', 5000);
        const hidden = await ev(`[...document.querySelectorAll('.artifact-viewer button')].filter(e => !e.disabled && e.getClientRects().length && getComputedStyle(e).visibility === 'hidden').length`);
        assert.ok(hidden > 0, 'the viewer keeps some controls laid out but hidden while it opens (what this suite is about)');
        await ev(`document.activeElement?.blur(); true`);
        await tab();
        const here = await ev(`(() => { const a = document.activeElement; return { tag: a.tagName.toLowerCase(), close: a.classList.contains('artifact-viewer-close'), inViewer: !!a.closest('.artifact-viewer') }; })()`);
        assert.ok(here.inViewer && here.close, `Tab reaches Close, the control shown, not a hidden one (the focus was left on <body>): ${JSON.stringify(here)}`);
        await tab();
        assert.equal(await ev(`document.activeElement.classList.contains('artifact-viewer-close')`), true, 'with Close the only control shown, Tab stays on it');
        console.log('PASS Tab skips the controls a dialog keeps hidden while it opens');
    } finally {
        await client.close().catch(() => {});
    }
})().catch(e => { console.error(e); process.exit(1); });
