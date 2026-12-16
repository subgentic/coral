// CDP_NO_HOVER=1 reproduces the desktop without a pointing device. #27060: every keyed reply has separate, usable Message actions and Save buttons.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const results = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 800, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`(() => {
                const a = window.__m.add('footer', 'R', 6, { sleeping: false });
                a.msgs.forEach((m, i) => { m.key = 'key-' + i; m.timestamp = new Date().toISOString(); });
                window._coralSetLiveSessions([window.__m.entry(a)]);
                localStorage.setItem('coral-live-view-mode', 'chat'); return true;
            })()`);
            await select('footer');
            const replies = '#live-history-messages .chat-bubble.assistant';
            await waitFor(`document.querySelectorAll('${replies} .chat-save-btn').length >= 2`, 'keyed replies', 12000);
            await waitFor(`document.querySelectorAll('${replies}[data-kids~="k-msg-time"]').length >= 2`, 'timestamps in keyed replies', 8000);
            await ev(framesJs(4));
            await waitFor(`[...document.querySelectorAll('${replies} .chat-save-btn')].every(b => !b.getAnimations().length)`, 'bookmark position settled');
            const boxes = await ev(`[...document.querySelectorAll('${replies}')].map(b => {
                b.scrollIntoView({ block: 'center', behavior: 'instant' });
                const check = sel => {
                    const btn = b.querySelector(sel); btn.focus({ preventScroll: true });
                    const r = btn.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
                    return { x:r.x, right:r.right, width:r.width, offset:getComputedStyle(btn).right, focus:btn === document.activeElement, hit:btn.contains(hit) };
                };
                return { menu:check('.chat-msg-menu-btn'), save:check('.chat-save-btn') };
            })`);
            // Copy is between Save and Message actions in the roving keyboard group.
            await ev(`document.querySelector('${replies} .chat-copy-btn').focus(); true`);
            for (const [key, code, target] of [['ArrowLeft', 37, 'chat-save-btn'], ['ArrowRight', 39, 'chat-copy-btn'], ['ArrowRight', 39, 'chat-msg-menu-btn']]) {
                for (const type of ['keyDown','keyUp']) await client.Input.dispatchKeyEvent({ type, key, code:key, windowsVirtualKeyCode:code });
                assert.ok(await ev(`document.activeElement.matches('${replies} .${target}')`), width + ' keyboard reaches ' + target);
            }
            console.log('MEASURE', width, JSON.stringify(boxes)); results.push(...boxes);
        }
        for (const {menu, save} of results) {
            assert.ok(save.x - menu.right >= 4, 'four pixels between the menu and bookmark');
            for (const b of [menu, save]) assert.ok(b.focus && b.hit && b.width >= 24, JSON.stringify(b));
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
