// #21784: a browser that opens with Computer, Team or Task ticked never paints the grouped list before group_by.css is in. The sheet is held (the request is paused), the page loads with Task ticked,
// the agents are listed: no task split is drawn while the sheet is out; once it arrives the split is drawn and styled (its sub-heading has no bullet and an indent).
// Run against an isolated dev server, on the harness's stand-in agents.
const assert = require('node:assert/strict');
const { framesJs } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const { safePaused } = require('./helpers/paused');
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD } = await connect();
 const { Fetch } = client;
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  // An old Task-only preference must not bring back phone Agents grouping.
  await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.removeItem('coral-agent-grouping'); localStorage.setItem('coral-group-team', 'false'); localStorage.setItem('coral-group-task', 'true'); } catch {} const RealTimeout = window.setTimeout; window.setTimeout = function (f, ms, ...a) { return ms === 3000 ? 0 : RealTimeout.call(this, f, ms, ...a); }; /* lazy_styles' 3 s give-up never fires, so the held sheet stays held however slow the machine is */ const Real = window.WebSocket; function Dead(u) { this.url = String(u); this.readyState = 0; } Dead.prototype.send = Dead.prototype.close = Dead.prototype.addEventListener = Dead.prototype.removeEventListener = function () {}; function W(u, p) { return /\\/ws\\/(coral|terminal)/.test(String(u)) ? new Dead(u) : p === undefined ? new Real(u) : new Real(u, p); } W.prototype = Real.prototype; W.CONNECTING = 0; W.OPEN = 1; W.CLOSING = 2; W.CLOSED = 3; window.WebSocket = W; // no feed: its first update would replace the mocked list with the test server's empty one
  window.__qaSeed = ['a1', 'a2', 'a3'].map(n => ({ name: n, prefix: 'P', n: 3, sleeping: false, display_name: n }));` });
  let held = null; const seen = [];
  safePaused(client, e => { seen.push(e.request.url); held = e.requestId; }); // the one request stays paused until the test lets it go
  await Fetch.enable({ patterns: [{ urlPattern: '*/css/group_by.css', requestStage: 'Request' }] });
  await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); // no wait for the load event: the page's test hooks load before it (#29118) and ask for the sheet that is held here, which holds the event too
  await waitFor(`!!window.__liveListServed`, 'the page has read its list');
  for (let i = 0; i < 400 && !held; i++) await ev(framesJs(1)); // the sheet's request is out (the page asked for it)
  await ev(framesJs(6)); // and a few frames pass with it held
  assert.ok(held, 'the page asked for group_by.css: ' + JSON.stringify(seen));
  assert.equal(await ev(`!!document.querySelector('#mobile-session-list .status-sub, #live-sessions-list .status-sub')`), false, 'no task split is drawn while its sheet is still out');
  assert.equal(await ev(`document.querySelectorAll('#mobile-session-list .session-group-item, #live-sessions-list .session-group-item').length`), 0, 'nor any unstyled row of the grouped list');
  await Fetch.continueRequest({ requestId: held });
  await waitFor(`document.querySelectorAll('#mobile-session-list .session-group-item').length===3`, 'all phone cards are drawn once the sheet is in');
  assert.equal(await ev(`document.querySelectorAll('#mobile-session-list .status-sub').length`),0,'saved Task grouping cannot restore the removed flat task split');
  assert.equal(await ev(`[...document.querySelectorAll('#mobile-agent-list fieldset[data-group-by]')].filter(e=>e.getClientRects().length).length`),0,'grouping pills remain absent');
  const st = await ev(`(() => { const h = document.querySelector('#mobile-session-list .session-group-item'), c = getComputedStyle(h); return { list: c.listStyleType, indent: parseFloat(c.paddingInlineStart) + parseFloat(c.marginInlineStart) }; })() /* the heading's indent: padding or, since #22105, margin */`);
  assert.equal(st.list, 'none', 'styled: ' + JSON.stringify(st)); assert.ok(st.indent > 0, 'styled card padding: ' + JSON.stringify(st));
  await Fetch.disable();
  console.log('group_by_first_frame_browser: ok');
 } finally { try { client.close(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
