// One way to update (#10834, the operator: the in-app update is very bad): the "Coral X available" notice no longer sends a person to GitHub's download page when Coral takes the update itself.
// Ready (downloaded and checked): no notice, the top bar's Update and relaunch and its ready notice are the way, and a person who asks gets the ready notice again. Coming (it updates itself,
// nothing is staged yet): no notice until it is ready (task #27131); a person who asked gets one line. Cannot (not enabled, Homebrew): the Download link stays. 1280 px, a stubbed status and check on the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const CHECK = { available: true, latest: '9.9.9', current: '1.0.0', release_url: 'https://github.com/subgentic/coral/releases/latest', release_notes: '- Something `new` in the list (#10735, #10787)' };
    const READY = { enabled: true, installed: '1.0.0', state: 'staged', staged: { version: '9.9.9', staged_at: new Date().toISOString(), days_ready: 0, verified: true }, relaunch: { available: true, reason: '', restarts: [], ack: 'a' } };
    const COMING = { enabled: true, installed: '1.0.0', state: 'none', not_ready_reason: 'not_promoted', relaunch: { available: false, reason: 'nothing_staged', restarts: [] } };
    const BREW = { ...COMING, install_kind: 'homebrew', upgrade_command: 'brew upgrade coral' };
    const OFF = { enabled: false };
    const PERMANENT = ['no_run_record', 'install_not_supported', 'updates_off', 'unsupported_platform', 'install_unavailable', 'max_mode', 'already_relaunched', 'not_verified'].map(r => [`permanent: ${r}`, { ...COMING, relaunch: { available: false, reason: r, restarts: [] } }]);
    const SWITCH_OFF = { ...COMING, not_ready_reason: 'switch_off' }; // automatic checks are off: nothing is on its way
    const APPLY_OFF = { ...COMING, relaunch: { available: false, reason: 'apply_not_enabled', restarts: [] } }; // installing from here is not turned on
    const toast = () => ev(`(() => { const t = document.getElementById('update-toast'); return t ? { text: t.innerText.replace(/\\s+/g, ' ').trim(), download: !!t.querySelector('.update-toast-download') } : null; })()`);
    const run = async status => {
        await ev(`(() => { document.getElementById('update-toast')?.remove(); const R = window.__realFetch || (window.__realFetch = window.fetch.bind(window)); window.fetch = (u, o) => { const p = new URL(String(u), location.href).pathname; const j = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })); if (p === '/api/system/update-check') return j(${JSON.stringify(CHECK)}); if (p === '/api/system/update') return j(${JSON.stringify(status)}); return R(u, o); }; return true; })()`);
        await ev(`window.checkForUpdates(true); true`);
        await new Promise(r => setTimeout(r, 1200)); // sleep-ok: the check, the status and the notice
        return toast();
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        const ready = () => ev(`document.querySelector('#update-ready-notice .update-ready-lead').textContent`);
        await ev(`localStorage.setItem('coral-update-ready-seen', '9.9.9'); true`); // answered with Later before
        assert.equal(await run(READY), null, 'ready: no second notice with a GitHub link');
        assert.equal(await ready(), 'Coral 9.9.9 is ready.', 'a person who asks is asked again');
        assert.equal(await run(COMING), null, 'coming: no update notice until it is ready');
        await waitFor(`document.body.innerText.includes('Coral v9.9.9 is out. It is not ready to install yet.')`, 'the person who asked gets one line');
        await ev(`document.querySelectorAll('.toast').forEach(t => t.remove()); window.checkForUpdates().then(() => true)`);
        assert.equal(await toast(), null, 'the automatic check says nothing');
        assert.equal(await ev(`[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('not ready to install yet'))`), false, 'not even the line');
        const brew = await run(BREW);
        assert.ok(brew && /Something new in the list/.test(brew.text) && !/#\d|`/.test(brew.text), 'the notes are plain words: no task numbers, no backticks: ' + JSON.stringify(brew));
        for (const [name, st] of [['off', OFF], ['homebrew', BREW], ['automatic checks off', SWITCH_OFF], ['apply not enabled', APPLY_OFF], ...PERMANENT]) { const t = await run(st); assert.ok(t && t.download, `${name}: the Download link stays: ` + JSON.stringify(t)); }
        console.log('PASS');
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
