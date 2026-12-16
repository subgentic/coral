// Task #27065: on a phone's first conversation the bottom bar showed for a moment and then left, a layout jump: the rule hiding it was in a sheet loaded on that first conversation. It is read on every
// frame from the selection on, with that sheet held back, as a slow phone gets it.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Fetch } = client;
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await client.Network.enable(); await client.Network.setCacheDisabled({ cacheDisabled: true });
        const held = [];
        await Fetch.enable({ patterns: [{ urlPattern: '*phone_agent_chrome*.css*' }] });
        safePaused(client, async ({ requestId }) => { held.push(requestId); });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`window.__m.add('flash-a', 'A', 3, { sleeping: false, display_name: 'Ada' }); true`);
        await waitFor(`window._coralGetLiveSessions().some(r => r.session_id === 'flash-a-id')`, 'the agent row', 8000);
        const BAR = `(() => { const n = document.getElementById('phone-nav'); return getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().height > 0; })()`;
        assert.equal(await ev(BAR), true, 'the agent list has the bar');
        await ev(`window.__bar = { shown: 0, frames: 0, padded: 0 }; const look = () => { if (document.body.classList.contains('live-session-active')) { window.__bar.frames++; if (${BAR}) window.__bar.shown++;
            if (parseFloat(getComputedStyle(document.querySelector('.layout')).paddingBottom) > 0) window.__bar.padded++; } requestAnimationFrame(look); }; requestAnimationFrame(look); // raf-ok: samples each drawn frame; every wait is a waitFor
            window.selectLiveSession('flash-a', 'claude', 'flash-a-id', 'local'); true`);
        await coralReady(ev, 'agentSelected', 'flash-a-id');
        await waitFor(`window.__bar.frames > 30`, 'the conversation drawn without the sheet', 8000);
        assert.ok(held.length > 0, 'the sheet was held back');
        const early = await ev(`window.__bar.frames`);
        for (const requestId of held) await Fetch.continueRequest({ requestId });
        await waitFor(`[...document.styleSheets].some(s => (s.href || '').includes('phone_agent_chrome') && s.cssRules.length) && window.__bar.frames > ${early + 10}`, 'the late sheet and the frames after it', 8000);
        assert.deepEqual(await ev(`({ shown: window.__bar.shown, padded: window.__bar.padded })`), { shown: 0, padded: 0 }, `the bar and its room are never drawn in the first conversation (${await ev('window.__bar.frames')} frames)`);
        // The bar is back on the list.
        await ev(`document.querySelector('#live-session-view .terminal-back-btn').click(); true`);
        await waitFor(`!document.body.classList.contains('live-session-active') && ${BAR}`, 'the list has the bar again', 6000);
        console.log('PASS the phone\'s first conversation never draws the bottom bar');
    } finally { await client.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
