// Task #26702: a cold Inbox open hints every stylesheet it fetches (the preload prelude on inbox_sidebar.js),
// so stylesheets start with the modules instead of one round trip after each module runs. Also caps static requests.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const MAX_STATIC = 230; // 197 today on a seeded server; a guard against growth, not a target
(async () => {
    const { client, Page, Emulation, ev, PRELOAD } = await connect();
    let fails = 0; const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fails++; };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev);
        await ev(`localStorage.clear(); true`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev);
        const staticCount = async () => +(await ev(`performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname.startsWith('/static/')).length`));
        // Let startup finish (its own lazy stylesheets included) so only what the Inbox open asks for lands after the click.
        for (let last = -1, stable = 0, i = 0; i < 150 && stable < 5; i++) { const n = await staticCount(); stable = n === last ? stable + 1 : 0; last = n; await new Promise(r => setTimeout(r, 200)); } // sleep-ok: settle poll for a network-idle check
        const t0 = +(await ev('performance.now()'));
        await ev(`window.switchNavTab('hub-inbox'); true`);
        // Wait until the static request count has been stable for 1 s.
        let last = -1, stable = 0;
        for (let i = 0; i < 120 && stable < 5; i++) {
            const n = +(await ev(`performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname.startsWith('/static/')).length`));
            stable = n === last ? stable + 1 : 0; last = n;
            await new Promise(r => setTimeout(r, 200)); // sleep-ok: settle poll for a network-idle check
        }
        const res = JSON.parse(await ev(`JSON.stringify({
            css: performance.getEntriesByType('resource').filter(e => e.startTime >= ${t0}).map(e => new URL(e.name).pathname).filter(p => p.endsWith('.css') && p.startsWith('/static/')),
            hinted: [...document.querySelectorAll('link[rel=preload][as=style]')].map(l => new URL(l.href).pathname),
            stat: performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname.startsWith('/static/')).length })`));
        const hinted = new Set(res.hinted);
        // Loaded from inside a function on a condition (live_needs.js:20, hub_join.js:36), and team_picker.css by the lazy team_picker.js (task #26764), so the line-start scan does not hint them.
        const CONDITIONAL = /\/css\/(hub_join|live_controls|team_picker)\.css$/;
        const unhinted = res.css.filter(p => !hinted.has(p) && !CONDITIONAL.test(p));
        console.log('static', res.stat, 'css', res.css.length, 'hinted', res.hinted.length);
        check(res.hinted.length > 0, 'the Inbox prelude adds stylesheet preload hints');
        check(unhinted.length === 0, 'every stylesheet a cold Inbox open fetches was hinted: ' + unhinted.slice(0, 5).join(','));
        check(res.stat <= MAX_STATIC, `static requests on a cold Inbox open ${res.stat} <= ${MAX_STATIC}`);
    } finally { await client.close(); }
    process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
