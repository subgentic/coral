// Task #27079 (Beta Tester, phone jump walk): after Sleep team was confirmed the page looked unchanged for about 19 s, until "now sleeping". The page says so at once (a notice that stays, the team's rows
// dimmed, the Board's box closed) until the answer is in, and a member Coral could not stop is named. The route is held by the test, so what is shown while it is out is what is checked. 1280 and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

async function run(width, height, mobile) {
    const TEAM = `qa-slp-${width}-${Date.now() % 100000}`;
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
        await seed(ev, TEAM);
        await ev(`(() => { window.__sleeps = 0; const R = window.fetch.bind(window); window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
            if (url.pathname === '/api/sessions/live/team/${TEAM}/sleep') { window.__sleeps++; return new Promise(done => { window.__answer = body => done(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })); }); }
            return R(u, o); }; return true; })()`);
        await openTeam(ev, waitFor, TEAM);
        const tab = name => ev(`(() => { window.__tp.allTabs().find(x => window.__tp.tabLabel(x) === ${JSON.stringify(name)}).click(); return true; })()`);
        const sleepTeam = async () => {
            const n = await ev(`window.__sleeps`);
            await ev(`window.toggleTeamSleep(${JSON.stringify(TEAM)}, 'sleep'); true`);
            await waitFor(`!!document.getElementById('confirm-modal-yes') && getComputedStyle(document.getElementById('confirm-modal')).display !== 'none'`, 'the Sleep team question');
            await ev(`document.getElementById('confirm-modal-yes').click(); true`);
            await waitFor(`window.__sleeps === ${n + 1}`, 'the sleep request is out');
        };
        const toasts = () => ev(`[...document.querySelectorAll('.toast .toast-message')].map(t => t.textContent)`);
        const rows = () => ev(`[...document.querySelectorAll('.agents-row')].map(r => getComputedStyle(r).opacity)`);
        const box = () => ev(`(() => { const i = document.getElementById('mb-post-input'); return i && { disabled: i.disabled, placeholder: i.placeholder }; })()`);

        await tab('Board');
        await waitFor(`!!document.getElementById('mb-post-input') && !document.getElementById('mb-post-input').disabled`, `${width}: the Board's box`);
        await sleepTeam();
        // at once: nothing has answered yet
        assert.deepEqual((await toasts()).filter(t => /to sleep/.test(t)), [`Putting team "${TEAM}" to sleep…`], `${width}: said at once`);
        assert.deepEqual(await box(), { disabled: true, placeholder: 'Putting the team to sleep…' }, `${width}: the Board's box says so`);
        await tab('Agents');
        await waitFor(`document.querySelectorAll('.agents-row').length === 2`, `${width}: the two agent rows`);
        assert.deepEqual(await rows(), ['0.6', '0.6'], `${width}: the rows are pending`);
        assert.ok((await toasts()).some(t => /to sleep…/.test(t)), `${width}: still said after a change of tab`);

        await ev(`window.__answer({ ok: true, sleeping: true, sessions_affected: 2, failed: [{ name: 'Backend Dev', session_id: 'sid-2', error: 'kill-session failed' }] }); true`);
        await waitFor(`[...document.querySelectorAll('.toast .toast-message')].some(t => /could not stop/.test(t.textContent))`, `${width}: the member that did not stop is named`);
        const after = await toasts();
        assert.ok(after.includes(`Team "${TEAM}" is asleep, but Coral could not stop Backend Dev: kill-session failed.`), `${width}: in these words: ${JSON.stringify(after)}`);
        assert.ok(!after.some(t => /to sleep…/.test(t)), `${width}: the progress notice is gone`);
        assert.equal(await ev(`document.adoptedStyleSheets.length`), 0, `${width}: nothing stays dimmed`);
        assert.deepEqual(await ev(`T.state.liveSessions.map(s => s.sleeping)`), [true, true], `${width}: both rows are asleep, the one that would not stop too`);

        // and one that stops them all
        await ev(`(() => { T.state.liveSessions.forEach(s => { s.sleeping = false; }); document.querySelectorAll('.toast').forEach(t => t.remove()); return true; })()`);
        await sleepTeam();
        await ev(`window.__answer({ ok: true, sleeping: true, sessions_affected: 2 }); true`);
        await waitFor(`[...document.querySelectorAll('.toast .toast-message')].some(t => /is now sleeping/.test(t.textContent))`, `${width}: the toast on finish`);
        assert.ok(!(await toasts()).some(t => /to sleep…/.test(t)), `${width}: and the progress notice is gone`);
    } finally { await removeBoards(ev, [TEAM]).catch(() => { }); await client.close(); }
}

(async () => {
    await run(1280, 900, false);
    await run(390, 844, true);
    console.log('PASS team_sleep_progress: Sleep team says so at once and names what did not stop, at 1280 and 390');
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
