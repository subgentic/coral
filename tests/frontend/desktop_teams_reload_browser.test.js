// Task #26468: a browser that opens with View: Teams shows its teams. The first draw has no agents yet, so the Agents
// section folds itself shut as an empty section; the Teams draw returned before the section's open/shut check ran, so it
// never opened again (3 team rows in the DOM, none visible) until a switch to Agents and back. At 390 the phone's own
// Teams list (no desktop Teams there) shows the same teams. Run against an isolated dev server, on the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const shot = Page => require('./helpers/browser_shot')(Page);
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD } = await connect();
 const snap = shot(Page);
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  // Teams chosen before this load; three teams of agents in the mocked list from the first read. No feed: its first
  // update would replace the mocked list with the test server's empty one.
  await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-desktop-agent-view', 'teams'); } catch {} const Real = window.WebSocket; function Dead(u) { this.url = String(u); this.readyState = 0; } Dead.prototype.send = Dead.prototype.close = Dead.prototype.addEventListener = Dead.prototype.removeEventListener = function () {}; function W(u, p) { return /\\/ws\\/(coral|terminal)/.test(String(u)) ? new Dead(u) : p === undefined ? new Real(u) : new Real(u, p); } W.prototype = Real.prototype; W.CONNECTING = 0; W.OPEN = 1; W.CLOSING = 2; W.CLOSED = 3; window.WebSocket = W;
  { const f = window.fetch, shut = () => innerWidth < 640 || !!document.querySelector('#live-sessions-list > .agents-loading') || document.querySelector('[data-section="live-sessions"]')?.classList.contains('collapsed') && document.getElementById('live-sessions-list')?.classList.contains('desktop-teams-list'); window.fetch = (url, opts) => /^\\/api\\/sessions\\/live(\\?|$)/.test(String(url)) && !window.__qaListLate ? (window.__qaListLate = 1, new Promise(r => { const go = () => r(f(url, opts)); if (shut()) return go(); const o = new MutationObserver(() => { if (shut()) { o.disconnect(); go(); } }); o.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['class'] }); })) : f(url, opts); } /* the app's first list read is answered only once an empty draw has shut the section and the Teams view has drawn, as on a real start (the bug's condition; a phone has no desktop Teams and is not held); since task #26872 the first draw is the "Getting Coral ready" banner, which keeps the section open, so the read is answered once that is drawn */
  window.__qaSeed = ['alpha', 'beta', 'gamma'].flatMap(team => ['Orchestrator', 'Developer'].map((role, i) => ({ name: team + '-' + role, prefix: team[0].toUpperCase(), n: 3, sleeping: false, display_name: role, board_project: team, board_is_orchestrator: i === 0 })));` });
  for (const [width, height] of [[1280, 900], [390, 844]]) {
   await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: false });
   for (const load of ['first load', 'reload']) {
    await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
    await waitFor(`!!window.__liveListServed`, `${width}, ${load}: the page has read its list`);
    if (width >= 640) {
     await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-row').length === 3`, `${width}, ${load}: three team rows are drawn`);
     await waitFor(`!!document.querySelector('#live-sessions-list')?.getClientRects().length && [...document.querySelectorAll('#live-sessions-list .desktop-team-row')].every(r => r.getClientRects().length)`, `${width}, ${load}: the Teams list and its rows are visible, not inside a shut section`, 4000);
    } else {
     await waitFor(`[...document.querySelectorAll('.phone-team-row')].filter(r => r.getClientRects().length).length === 3`, `${width}, ${load}: the phone's own Teams list shows the three teams (no desktop Teams on a phone, task #26217)`, 4000);
     assert.equal(await ev(`document.querySelectorAll('.desktop-team-row').length`), 0, `${width}: no desktop team rows on a phone`);
    }
    const sec = `document.querySelector('[data-section="live-sessions"]')`;
    await waitFor(`!${sec}.classList.contains('collapsed')`, `${width}, ${load}: the Agents section is open`, 4000);
    if (load === 'reload') await snap(`teams-reload-${width}`);
   }
  }
  console.log('PASS desktop_teams_reload_browser');
 } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
