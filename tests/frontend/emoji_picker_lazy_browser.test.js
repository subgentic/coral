// The icon picker keeps its code and CSS off startup and loads styling before opening.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    try {
        await Page.enable();
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 820, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
            await waitFor(`typeof window.setAgentIcon === 'function'`, 'icon action ready', 15000);
            assert.equal(await ev(`performance.getEntriesByType('resource').some(e => /emoji_picker\.(js|css)$/.test(e.name))`), false, 'picker stays off startup');
            await ev(`window.setAgentIcon('picker-test', 'claude', 'picker-test').then(() => true)`);
            await waitFor(`!!document.querySelector('.emoji-picker-btn')`, 'picker opened', 10000);
            const shape = await ev(`(() => { const p = document.querySelector('.emoji-picker'), s = getComputedStyle(p); return { position: s.position, width: s.width, display: s.display, buttons: p.querySelectorAll('.emoji-picker-btn').length, css: !!document.querySelector('link[href$="emoji_picker.css"]') }; })()`);
            assert.deepEqual(shape, { position: 'fixed', width: '320px', display: 'flex', buttons: 60, css: true });
            await ev(`document.querySelector('.emoji-picker-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
            assert.equal(await ev(`!!document.querySelector('.emoji-picker')`), false);
            await ev(`import((window.__coralStatic || '/static/') + 'emoji_picker.js').then(m => m.showEmojiPicker(value => { window.__pickedEmoji = value; })).then(() => true)`);
            await ev(`(() => { const s = document.querySelector('.emoji-picker-search'); s.value = '🦊'; s.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.emoji-picker-btn').click(); })(); true`);
            assert.equal(await ev(`window.__pickedEmoji`), '🦊', 'filtered emoji is selected');
            assert.equal(await ev(`!!document.querySelector('.emoji-picker')`), false);
        }
        console.log('PASS picker lazy code/CSS, styled first open, Escape, filtering and selection at 1280/390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
