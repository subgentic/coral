// Settings > Coral Hub and remote access, "Require a trusted device for Hub actions" (task #23783, coral-hub Security's ask 3b): while the switch is OFF, Coral's own screen says in a visible line beside the access
// level (the switch itself is behind More Coral Hub permissions) that an action sent through Coral Hub is trusted without a device signature; the line is gone while the switch is on and while the environment holds it on.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const OFF = 'Hub actions are trusted without a device signature.';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => { await window.__coral.buildAllLazy(); const real = window.fetch; const json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
            window.__st = { configured: true, state: 'connected', hub_url: 'https://app.coralhub.dev', label: 'my-mac', server_id: 'srv_x', max_mode: 'launch', max_mode_saved: true };
            window.fetch = async (u, o = {}) => { const p = String(u).split('?')[0]; if (p.endsWith('/api/board/projects')) return json([]); if (p.endsWith('/api/cloud/link-keys')) return json({ keys: [] }); if (p.endsWith('/api/cloud/status')) return json(window.__st); if (/hub-operator/.test(p)) return json({ linked: true, disabled: false, recent_actions: [] }); return real(u, o); };
            const cc = await import((window.__coralStatic || '/static/') + 'cloud_connect.js'); cc.initCloudConnect(); window.__cc = cc; await cc.loadCloudStatus(); return true; })()`);
        await ev(`window.showSettingsModal().then(() => true)`);
        await waitFor(`!!document.getElementById('settings-tab-network')`, 'the Settings dialog', 8000);
        await ev(`document.getElementById('settings-tab-network').click(); true`);
        await waitFor(`!!document.querySelector('#settings-modal .settings-pane:not([hidden])[data-group=network]')`, 'Network open', 6000);
                const line = () => ev(`(() => { const e = document.getElementById('settings-cloud-require-device-off'); const st = document.getElementById('settings-cloud-require-device-state'); const sw = document.getElementById('settings-cloud-require-device'); return { shown: !!e && !e.hidden && e.checkVisibility({ checkVisibilityCSS: true }), text: e ? e.textContent : null, checked: sw && sw.checked, onText: st ? st.textContent : '', closed: !document.getElementById('settings-cloud-more').open }; })()`);
        const reload = async st => { await ev(`window.__st = Object.assign(window.__st, ${JSON.stringify(st)}); window.__cc.loadCloudStatus().then(() => true)`); await waitFor(`document.getElementById('settings-cloud-require-device').checked === ${st.require_trusted_device === true}`, 'the switch drawn', 4000); await ev(`document.getElementById('settings-cloud-require-device-off').scrollIntoView({ block: 'center' }); true`); };

        console.log('1. the switch is off: the line is shown, beside the switch, in these words');
        await reload({ require_trusted_device: false });
        let l = await line();
        assert.equal(l.checked, false, 'the switch is off'); assert.equal(l.text, OFF, 'the off line says what it rests on'); assert.equal(l.shown, true, 'and it is visible'); assert.equal(l.closed, true, 'with More still closed: the person need not open anything');
        await shot('require-device-off-1280');

        console.log('2. the switch is on: the off line is gone and the on line says what is refused');
        await reload({ require_trusted_device: true });
        l = await line();
        assert.equal(l.checked, true); assert.equal(l.shown, false, 'the off line is gone'); assert.match(l.onText, /^On: Hub actions that are not signed/, 'the on line is there');

        console.log('3. held on by the environment: no off line either');
        await reload({ require_trusted_device: true, require_trusted_device_env: true });
        l = await line();
        assert.match(l.onText, /^On because Coral was started with/); assert.equal(l.shown, false, 'no off line');

        console.log('4. off again: the line comes back');
        await reload({ require_trusted_device: false, require_trusted_device_env: false });
        l = await line(); assert.equal(l.shown, true, 'the off line is back'); assert.equal(l.text, OFF);

        console.log('5. at 390 px the line is visible and does not overflow');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await ev(`document.getElementById('settings-cloud-require-device-off').scrollIntoView({ block: 'center' }); true`);
        l = await line(); assert.equal(l.shown, true);
        assert.equal(await ev(`(() => { const e = document.getElementById('settings-cloud-require-device-off'); return e.scrollWidth <= e.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth; })()`), true, 'no sideways scroll');
        await shot('require-device-off-390');
        console.log('PASS the off line shows while the switch is off and hides when it is on');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
