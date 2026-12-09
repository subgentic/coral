// Task #24582: Settings > Appearance > Theme must say what the page shows. With no theme saved on this computer the page follows this browser's own choice (theme_init.js), and the list used to say Dark over a
// light page. Also: Add computer on the Computers page opens its dialog at 1280 and 390. Isolated dev server; the settings are put back by the guard.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const guard = await require('./helpers/settings_guard').guardSettings();
    const put = body => ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.status)`);
    const settle = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: the page applies the theme in a frame
    const load = async () => { await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings'); };
    const openSettings = async () => { await ev(`window.showSettingsModal(); true`); await waitFor(`!!document.getElementById('settings-theme') && document.getElementById('settings-theme').options.length > 0`, 'the theme control', 15000); await settle(600); };
    const both = () => ev(`({ page: document.documentElement.dataset.theme, shown: document.getElementById('settings-theme').value })`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await load();
        // 1. nothing saved here: the list says what the page follows
        for (const [local, os, page, shown] of [['light', 'dark', 'light', 'light'], ['system', 'light', 'light', 'system'], ['system', 'dark', 'dark', 'system'], [null, 'light', 'dark', 'dark'], ['dark', 'light', 'dark', 'dark']]) {
            assert.equal(await put({ theme: '', custom_theme: '' }), 200);
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: os }] });
            await ev(local ? `localStorage.setItem('coral-theme', ${JSON.stringify(local)}); true` : `localStorage.removeItem('coral-theme'); true`);
            await load(); await openSettings();
            assert.deepEqual(await both(), { page, shown }, `nothing saved, this browser's choice ${local}, system ${os}: the page and the list agree`);
        }
        // 2. a saved theme wins, as before
        await put({ theme: 'dark', custom_theme: '' }); await ev(`localStorage.setItem('coral-theme', 'light'); true`);
        await load(); await openSettings();
        assert.deepEqual(await both(), { page: 'dark', shown: 'dark' }, 'a saved Dark is shown, and is what the page follows');
        // 3. Add computer opens its dialog, at 1280 and 390
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await load();
            await ev(`window.switchNavTab('servers'); true`);
            await waitFor(`!!document.querySelector('[data-action=add]') && document.querySelector('[data-action=add]').getClientRects().length > 0`, `at ${w}px: Add computer is shown`, 15000);
            await ev(`document.querySelector('[data-action=add]').click(); true`); await waitFor(`!!document.querySelector('.ssh-choice[data-way="address"]')`, 'Add computer\'s ways (task #25318)', 8000); await ev(`document.querySelector('.ssh-choice[data-way="address"]').click(); true`);
            await waitFor(`!!document.querySelector('.shj-dialog') && document.querySelector('.shj-dialog').open`, `at ${w}px: Add computer opens its dialog`, 8000);
        }
        console.log('PASS the Settings theme list matches the page; Add computer opens its dialog at 1280 and 390');
    } finally { await guard.restore().catch(() => {}); await client.close(); }
})().catch(e => { console.error(e.message); process.exit(1); });
