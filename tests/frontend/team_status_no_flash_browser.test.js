// #14569 (cdp-gate team_redraw_keeps_scroll, 7 of 10 red on Linux CI): the team page's status line keeps ONE height while the team's availability read is on its way and after it lands (a seeded team with live agents says 'Waiting for first signal' from the live list, two lines at 390 px, then 'All well', one line, when the read lands): a height that changes above a scrolled page moves it (scroll anchoring), which is what that suite measured. 390 px; the status route is delayed by the page.
// count arrives on a poll (drawCounts), and the preview pane's tab strip when a title arrives (revealActiveTab). A page scrolled down, a count that changes, the strip redrawn: the scroll positions are the ones they were.
// Real isolated dev server (helpers/team_page.js).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const TEAM = `qa-status-${Date.now() % 100000}`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 420, deviceScaleFactor: 1, mobile: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
        await seed(ev, TEAM);
        // the availability read (GET /api/board/<team>/status) is slow: a live list message (coral:needs-updated) arrives meanwhile
        await ev(`(() => { const prev = window.fetch.bind(window); window.__statusMode = 'slow'; window.__statusSeen = [];
            window.fetch = (url, opts) => { const u = new URL(String(url), location.href); if (!/\\/api\\/board\\/[^/]+\\/status$/.test(u.pathname)) return prev(url, opts); window.__statusSeen.push(window.__statusMode);
                if (window.__statusMode === 'fail') return Promise.resolve(new Response('{}', { status: 500 }));
                return new Promise(r => setTimeout(() => r(prev(url, opts)), 2500)); }; return true; })()`);
        await openTeam(ev, waitFor, TEAM).catch(() => {});
        // a phone's bar is ONE 56 px row (team mock v4, Gemini's MUST-12, task #22446): the status line is its live region, for a screen reader, and the bar shows it as a badge beside the name, so what must keep one height
        // above a scrolled page is the bar itself (h); the line's own text is still read
        const sample = () => ev(`(() => { const s = document.getElementById('team-page-status'), hd = document.getElementById('team-page-head'); return s && hd ? { text: s.textContent, shown: getComputedStyle(hd).display !== 'none', h: Math.round(hd.getBoundingClientRect().height) } : null; })()`);
        const seen = [];
        for (let i = 0; i < 6; i++) { await ev(`document.dispatchEvent(new CustomEvent('coral:needs-updated')); true`); seen.push(await sample()); await new Promise(r => setTimeout(r, 200)); } // sleep-ok: samples while the read is still on its way
        assert.ok(seen.every(x => x), 'the status element and the bar are there: ' + JSON.stringify(seen));
        assert.ok(seen.every(x => !/unavailable/i.test(x.text)), 'before the first read lands the line does not say Status unavailable: ' + JSON.stringify(seen));
        const hs = new Set(seen.map(x => x.h));
        assert.ok(hs.size === 1, 'the bar keeps ONE height while the read is on its way: ' + JSON.stringify(seen));
        // the read lands: the words change, the height does not
        await new Promise(r => setTimeout(r, 2200)); // sleep-ok: the delayed read lands
        const landed = await sample();
        assert.ok(landed.shown && landed.h === [...hs][0], 'after the read lands the bar is the same height (it changed from ' + [...hs][0] + ' to ' + landed.h + '): ' + JSON.stringify(landed));
        assert.ok(landed.h >= 56 && landed.h <= 57, 'the bar is one 56 px row (390 px): ' + JSON.stringify(landed));
        // a team with no live rows whose read FAILS says 'Status unavailable', and the bar keeps its height then too (the Orchestrator's case): the live list stands in for a failed read, so it is emptied here
        await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(m => { m.state.liveSessions = []; window.__statusMode = 'fail'; document.dispatchEvent(new CustomEvent('coral:team-sleep-changed', { detail: { team: ${JSON.stringify(TEAM)} } })); return true; })`);
        await waitFor(`/unavailable/i.test((document.getElementById('team-page-status') || {}).textContent || '')`, 'a failed read of a team with no live rows says Status unavailable', 8000);
        const unavailable = await sample();
        assert.ok(unavailable.shown && unavailable.h === landed.h, 'with Status unavailable the bar is the same height (it would shift a scrolled page otherwise): ' + JSON.stringify(unavailable));
        console.log('team_status_no_flash: ok');
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
