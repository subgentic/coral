// Task #25751: the Settings > Inbox switch "While you were away" saves. Tick it off, wait for the save, reload, reopen Settings: still off, and the saved value is false.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const load = async () => { await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    const openAway = async () => {
        await ev(`(async () => { await window.showSettingsModal(); return true; })()`);
        await waitFor(`!!document.getElementById('settings-inbox-away')`, 'the away switch', 8000);
        await ev(`import(${S} + 'settings_nav.js').then(m => m.openSettingsGroup('needs-you')).then(() => true)`);
    };
    const saved = () => ev(`fetch('/api/settings').then(r => r.json()).then(j => String((j.settings || j).inbox_away).toLowerCase())`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await load(); await openAway();
        assert.equal(await ev(`document.getElementById('settings-inbox-away').checked`), true, 'on by default');
        await ev(`document.getElementById('settings-inbox-away').click(); true`);
        await waitFor(`fetch('/api/settings').then(r => r.json()).then(j => String((j.settings || j).inbox_away).toLowerCase() === 'false')`, 'the switch was saved off', 15000);
        await load(); await openAway();
        await waitFor(`document.getElementById('settings-inbox-away').checked === false`, 'reopened Settings shows it off', 8000);
        await ev(`document.getElementById('settings-inbox-away').click(); true`);
        await waitFor(`fetch('/api/settings').then(r => r.json()).then(j => String((j.settings || j).inbox_away).toLowerCase() === 'true')`, 'the switch was saved on again', 15000);
        await load(); await openAway();
        await waitFor(`document.getElementById('settings-inbox-away').checked === true`, 'reopened Settings shows it on', 8000);
        console.log('inbox away setting: ok');
    } finally { try { await client.close(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
