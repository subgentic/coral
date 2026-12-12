// Task #26114: New team's setup check shows only when something needs the person (task #24302), so it stays hidden while the folder is being read, not only after. The read asks the server
// where the folder is and then whether the provider is installed and signed in (a sign-in ask takes 1 to 6 s); the box was shown, empty, for that whole time, and new_team_simpler caught it on a
// loaded batch ("no setup check shown"). Here the read is held open: the box must stay hidden while it waits, and after it ends with nothing failing. 1280 and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, openNewTeam, T, N } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady, settle } = require('./helpers/wait').bind(ev);
    let fails = 0;
    const check = (ok, what) => { if (ok) console.log(`      [ok] ${what}`); else { fails++; console.log(`      [FAIL] ${what}`); } };
    const shown = () => ev(`(() => { const w = document.querySelector('[data-launch-where="team"]'); return !!w && !w.hidden && w.getClientRects().length > 0; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev);
            // /api/launch/where for the typed folder waits until the test lets it go; everything else is the stand-in server's (the folder is not a repository, nothing fails)
            await ev(`(() => { const real = window.fetch; window.__held = []; window.__whereAsks = 0; window.__let = false; window.fetch = (u, o) => { const p = new URL(String(u), location.href);
                if (p.pathname === '/api/launch/where' && (p.searchParams.get('path') || '') === '/work/held-folder') { window.__whereAsks++; if (window.__let) return Promise.resolve(new Response(JSON.stringify({ path: '/work/held-folder', exists: true, is_repo: false }), { headers: { 'content-type': 'application/json' } })); return new Promise(r => window.__held.push(() => r(new Response(JSON.stringify({ path: '/work/held-folder', exists: true, is_repo: false }), { headers: { 'content-type': 'application/json' } })))); }
                return real(u, o); }; return true; })()`);
            await openNewTeam(ev, waitFor);
            const t = T(ev, waitFor);
            await t.type('input', N.teamName, 'held-check'); await t.type('input', N.folder, '/work/held-folder');
            await waitFor(`window.__whereAsks > 0`, 'the folder is being read', 8000);
            await settle(300);
            check(!(await shown()), `${width}: no setup check while the folder is read (${JSON.stringify(await ev(`(document.querySelector('[data-launch-where="team"]') || {}).textContent || ''`))})`);
            await ev(`window.__let = true; window.__held.splice(0).forEach(go => go()); true`); // every read from now on is answered at once
            await waitFor(`!!document.querySelector('[data-launch-where="team"]')`, 'the check is drawn', 8000);
            await settle(600);
            check(!(await shown()), `${width}: and none after it, with nothing that needs the person`);
            await ev(`window.hideLaunchModal && window.hideLaunchModal(); true`);
        }
        assert.equal(fails, 0, `${fails} check(s) failed`);
        console.log('PASS New team shows no setup check while it reads the folder');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
