// #27509. The Analytics Computer menu must fit beside the sidebar at large text.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const issues = [];
    try {
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 1000, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev("window.switchNavTab('tokens'); true");
        const bar = "document.getElementById('cost-computer-pick')";
        await waitFor(`${bar}?.querySelectorAll('[role=option]').length === 2`, 'both linked computers');
        for (const width of [1024, 1280, 1800]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 1000, deviceScaleFactor: 1, mobile: false });
            for (const size of [16, 32]) {
                await ev(`document.documentElement.style.fontSize = '${size}px'; true`);
                await ev(framesJs(4));
                await ev(`${bar}.querySelector('.computer-bar-button').click(); true`);
                await waitFor(`${bar}.querySelector('[role=listbox]:not([hidden])')`, 'open computer menu');
                const menu = await ev(`(() => {
                    const list = ${bar}.querySelector('[role=listbox]');
                    const { left, right, top, bottom } = list.getBoundingClientRect();
                    const reachable = [...list.querySelectorAll('[role=option]')].every(option => {
                        const r = option.getBoundingClientRect();
                        return option.contains(document.elementFromPoint(r.right - 8, r.top + r.height / 2));
                    });
                    return { left, right, top, bottom, reachable };
                })()`);
                if (menu.left < 0 || menu.right > width || menu.top < 0 || menu.bottom > 1000 || !menu.reachable)
                    issues.push({ width, size, ...menu });
                await client.Input.dispatchKeyEvent({ type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                await waitFor(`${bar}.querySelector('[role=listbox]').hidden`, 'Escape closed the menu');
            }
        }
        assert.deepEqual(issues, [], 'open menu and both options stay on screen');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
