// Task #28163: Send reply in a real board question's box paints its response (Send disabled, or the box gone) in the first frame after the press, before the
// box closes, the question leaves the list and the list redraws. Those ran inside the click, before any frame: 100-280 ms on a slow machine
// (inbox_question_feedback --stress). Here a redraw that costs 150 ms (a listener on coral:action-start, the event the list redraws on) stands for the slow machine,
// and the check is the order, not a time: the first frame after Send comes before that redraw starts. Before the fix the redraw ran inside the click and the first frame
// came after it (172 ms on the mini); a bound in milliseconds would measure the machine instead.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');
async function httpJson(method, path, body, headers = {}) {
 const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
 return { status: r.status, data: await r.json().catch(() => null) };
}
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const guard = await require('./helpers/settings_guard').guardSettings();
 const board = 'sendpaint-' + Date.now().toString(36);
 let agent;
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
  agent = await launchStandIn(httpJson, { displayName: 'Paint Writer' });
  assert.ok(agent.sid, agent.diag);
  assert.ok((await httpJson('POST', `/api/board/${board}/subscribe`, { subscriber_id: 'Paint Writer', job_title: 'Writer', session_name: 'claude-' + agent.sid })).status < 300);
  for (const width of [1280, 390]) {
   const name = `Pick a colour ${width}`;
   const posted = await httpJson('POST', `/api/board/${board}/messages`, { subscriber_id: 'Paint Writer', content: '@Operator ' + name + '?', ask: true }, { 'X-Coral-Session-Token': agent.token });
   assert.equal(posted.status, 200, JSON.stringify(posted));
   await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
   await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>true)`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
   const row = `[...document.querySelectorAll('#group-table-view .nl-row')].find(r=>r.textContent.includes(${JSON.stringify(name)}))`;
   await waitFor(`!!(${row})?.querySelector('button[aria-label^="Answer the question of"]')`, 'real question row', 15000);
   await ev(`(${row}).querySelector('button[aria-label^="Answer the question of"]').click(), true`);
   await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open] textarea')`, 'answer box opens', 8000);
   // The slow redraw: 150 ms of work each time the list starts to redraw for the person's own action.
   await ev(`(()=>{window.__slowRedraw=()=>{if(window.__send&&window.__send.redraw===null)window.__send.redraw=Math.round(performance.now()-window.__send.t);const end=performance.now()+150;while(performance.now()<end){}};document.addEventListener('coral:action-start',window.__slowRedraw);return true})()`);
   await ev(`(()=>{const d=document.querySelector('dialog.inbox-ask-dialog[open]'),box=d.querySelector('textarea'),b=d.querySelector('.inbox-ask-send');box.value='Teal, please.';box.dispatchEvent(new Event('input',{bubbles:true}));const t=performance.now();window.__send={t,reply:null,redraw:null,sent:null};b.click();const tick=()=>{const s=window.__send,now=performance.now()-t;if(s.reply===null&&(b.disabled||!d.isConnected))s.reply=Math.round(now);if(!document.querySelector('dialog.inbox-ask-dialog[open]')){s.sent=Math.round(now);return;}if(now<4000)requestAnimationFrame(tick)};requestAnimationFrame(tick);return true})()`); // raf-ok: measure the first painted response; the outer waitFor bounds a hidden page
   await waitFor(`window.__send.sent!==null && !(${row})`, 'the reply closes the box and the question leaves the list', 8000);
   const sample = await ev(`(()=>{document.removeEventListener('coral:action-start',window.__slowRedraw);return window.__send})()`);
   assert.ok(sample.reply !== null && sample.redraw !== null && sample.reply <= sample.redraw, `${width} px: the first frame after Send shows it pressed, before the list's redraw starts: ` + JSON.stringify(sample));
   // The box closes when the reply starts out, not when the server has it: wait for the reply on the board (bounded).
   let answered = null;
   for (const end = Date.now() + 8000; Date.now() < end;) { answered = await httpJson('GET', `/api/board/${board}/messages/all?limit=50`); if (JSON.stringify(answered.data || '').includes('Teal, please.')) break; await new Promise(r => setTimeout(r, 100)); } // sleep-ok: 100 ms poll of the server, bounded at 8 s
   assert.ok(JSON.stringify(answered.data || '').includes('Teal, please.'), `${width} px: the reply was posted: ` + JSON.stringify(answered).slice(0, 300));
   console.log(`  ok  ${width} px: Send paints at ${sample.reply} ms, the redraw starts at ${sample.redraw} ms, the box closed at ${sample.sent} ms, the reply is on the board`);
  }
  console.log('inbox_question_send_paint: all checks passed');
 } finally { if (agent) await agent.stop().catch(() => {}); await removeBoards(ev, [board]).catch(() => {}); await guard.restore(); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
