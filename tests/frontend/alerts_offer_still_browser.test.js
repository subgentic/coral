// The alerts offer waits for a still pointer (#16841, walk 34 F12 and walk 26 M3): the strip pushes the page down by its height, so while the pointer is moving it stays away (a click aimed at a menu item
// landed on what moved), and it arrives once the pointer has been still for a second. There is no time cap (#22632): clicking past 8 s does not bring it. 1280 px, isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    const MOD = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        await ev(`(() => { function N() {} Object.defineProperty(N, 'permission', { get: () => 'default' }); N.requestPermission = async () => 'granted'; window.Notification = N; localStorage.clear(); return true; })()`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await waitFor(`!!document.querySelector('header.top-bar')`, 'the page');
        const top = () => ev(`Math.round(document.querySelector('main, .main-content, #main-content, body').getBoundingClientRect().top + (document.querySelector('.view-list-item, button')?.getBoundingClientRect().top || 0))`);
        const before = await top();
        await ev(`import(${MOD} + 'alerts_offer.js').then(m => m.offerAlertsAfterLaunch())`);
        for (let i = 0; i < 15; i++) { await ev(`document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))`); await new Promise(r => setTimeout(r, 200)); /* sleep-ok: the pointer keeps moving at a human's pace */ }
        assert.equal(await ev(`!!document.getElementById('alerts-offer-banner')`), false, 'no offer while the pointer is moving');
        assert.equal(await top(), before, 'nothing on the page moved while the pointer was moving');
        // #22632: a person who keeps clicking past 8 s (the old cap showed it anyway at 8 s and the page moved down 45 px under the pointer, task #22585). Real mouse clicks on the top bar's empty middle, every 300 ms for 10 s.
        const ref = () => ev(`Math.round(document.getElementById('group-table-view').getBoundingClientRect().top)`), refBefore = await ref();
        const t0 = Date.now();
        while (Date.now() - t0 < 10000) { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: 640, y: 27, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }); await new Promise(r => setTimeout(r, 300)); /* sleep-ok: clicks at a person's pace */ }
        assert.equal(await ev(`!!document.getElementById('alerts-offer-banner')`), false, 'no offer while the person keeps clicking, even past 8 s');
        assert.equal(await ref(), refBefore, 'the page under the pointer did not move while the person kept clicking');
        await waitFor(`!!document.getElementById('alerts-offer-banner')`, 'the offer comes once the pointer is still', { timeout: 6000 });
        console.log('alerts_offer_still_browser: ok');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
