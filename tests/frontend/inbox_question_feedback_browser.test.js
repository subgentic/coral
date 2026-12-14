// #26353: real board questions, cold Answer opening and Send reply at both widths.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const evidence = fs.mkdtempSync(os.tmpdir() + '/coral-inbox-question-');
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
 const board = 'feedback-' + Date.now().toString(36);
 let agent;
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
  agent = await launchStandIn(httpJson, { displayName: 'Feedback Writer' });
  assert.ok(agent.sid, agent.diag);
  assert.ok((await httpJson('POST', `/api/board/${board}/subscribe`, { subscriber_id: 'Feedback Writer', job_title: 'Writer', session_name: 'claude-' + agent.sid })).status < 300);
  for (const width of [1280, 390]) for (const mode of ['cold', 'warm']) {
   const name = `Choose rollout ${width} ${mode}`;
   const posted = await httpJson('POST', `/api/board/${board}/messages`, { subscriber_id: 'Feedback Writer', content: '@Operator ' + name + '?', ask: true }, { 'X-Coral-Session-Token': agent.token });
   assert.equal(posted.status, 200, JSON.stringify(posted));
   await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
   if (mode === 'cold') { await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); }
   else await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>true)`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
   const row = `[...document.querySelectorAll('#group-table-view .nl-row')].find(r=>r.textContent.includes(${JSON.stringify(name)}))`;
   await waitFor(`!!(${row})?.querySelector('button[aria-label^="Answer the question of"]')`, 'real question row', 15000);
   await ev(`(()=>{const row=(${row}),b=row.querySelector('button[aria-label^="Answer the question of"]'),t=performance.now();window.__question={width:innerWidth,mode:${JSON.stringify(mode)},opening:null,editor:null,reply:null,sent:null,requests:[]};const real=fetch;window.fetch=(u,o={})=>{window.__question.requests.push({url:String(u),method:o.method||'GET',at:Math.round(performance.now()-t)});return real(u,o)};b.click();const tick=()=>{const s=window.__question,now=performance.now()-t;if(s.opening===null&&(row.getAttribute('aria-busy')==='true'||b.disabled))s.opening=Math.round(now);if(document.querySelector('dialog.inbox-ask-dialog[open] textarea')){s.editor=Math.round(now);return;}if(now<4000)requestAnimationFrame(tick)};requestAnimationFrame(tick);return true})()`); // raf-ok: measure the first painted response; the outer waitFor bounds a hidden-page failure
   await waitFor(`window.__question.editor!==null`, 'answer editor opens', 8000);
   const opening = await ev(`window.__question`);
   assert.ok(opening.opening !== null && opening.opening < 100, JSON.stringify(opening));
   await ev(`(()=>{const d=document.querySelector('dialog.inbox-ask-dialog[open]'),box=d.querySelector('textarea'),b=d.querySelector('.inbox-ask-send');box.value='Use a gradual rollout.';box.dispatchEvent(new Event('input',{bubbles:true}));const t=performance.now();b.click();const tick=()=>{const s=window.__question,now=performance.now()-t;if(s.reply===null&&(b.disabled||!d.isConnected))s.reply=Math.round(now);if(!document.querySelector('dialog.inbox-ask-dialog[open]')){s.sent=Math.round(now);return;}if(now<4000)requestAnimationFrame(tick)};requestAnimationFrame(tick);return true})()`); // raf-ok: measure the first painted response; the outer waitFor bounds a hidden-page failure
   await waitFor(`window.__question.sent!==null && !(${row})`, 'reply closes question and removes its row', 8000);
   const sample = await ev(`window.__question`);
   assert.ok(sample.reply !== null && sample.reply < 100, JSON.stringify(sample));
   fs.appendFileSync(evidence + '/timings.jsonl', JSON.stringify(sample) + '\n');
  }
 } finally { if (agent) await agent.stop().catch(() => {}); await removeBoards(ev, [board]).catch(() => {}); await guard.restore(); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
