// Beta walk MUST (task #22189): at doubled text the Kind button grows with its words (they stay inside its border), and "Show older actions" is flush with the list's left edge (the mock, #287530). 1280 and 390, 100% and 200% text.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
 const actions = Array.from({ length: 200 }, (_, i) => ({ id: 1000 - i, team: 'coral-go-team', at: new Date(Date.now() - (i + 1) * 60000).toISOString(), action: 'prompt_allow', item_kind: 'agent', item_id: 'claude-bob', title: '', note: 'Yes', source: 'local' }));
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  for (const width of [1280, 390]) for (const size of ['', '200%']) {
   const at = `${width} ${size || '100%'}`;
   await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
   await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
   await ev(`(() => { window.T.state.settings = { ...window.T.state.settings, inbox_welcome:'off' }; const real=window.fetch; window.fetch=(u,o)=>{ const path=new URL(u,location.href).pathname; if(path==='/api/activity') return Promise.resolve(new Response(JSON.stringify({actions:${JSON.stringify(actions)},check:{intact:true,rows:200}}),{status:200,headers:{'content-type':'application/json'}})); return real(u,o); }; window.switchNavTab('hub-inbox'); })()`);
   await ev(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('activity'))`);
   await waitFor(`!!document.querySelector('.activity-more') && !!document.querySelector('.al-kind-menu button')`, `${at}: Show older actions and Kind`, 10000);
   await ev(`document.documentElement.style.fontSize = ${JSON.stringify(size)}; true`); await ev(framesJs(4));
   await shot(`activity-kind-${width}-${size ? '200' : '100'}`);
   await ev(`document.querySelector('.activity-more').scrollIntoView({block:'center'}); true`); await ev(framesJs(2));
   const m = await ev(`(() => { const k = document.querySelector('.al-kind-menu .task-more-btn'), kr = k.getBoundingClientRect(); const rg = document.createRange(); rg.selectNodeContents(k); const tr = rg.getBoundingClientRect(); const more = document.querySelector('.activity-more').getBoundingClientRect(); const list = document.querySelector('.al-row').getBoundingClientRect(); return { kTop: kr.top, kBottom: kr.bottom, tTop: tr.top, tBottom: tr.bottom, moreLeft: more.left, listLeft: list.left }; })()`);
   assert.ok(m.tTop >= m.kTop - 0.5 && m.tBottom <= m.kBottom + 0.5, `${at}: the words of Kind stay inside the button ${JSON.stringify(m)}`);
   assert.ok(Math.abs(m.moreLeft - m.listLeft) <= 1, `${at}: Show older actions is flush with the list ${JSON.stringify(m)}`);
   await shot(`activity-kind-more-${width}-${size ? '200' : '100'}`);
  }
  console.log('PASS Activity: Kind grows with its words; Show older actions is flush with the list');
 } catch (e) { console.error('FAIL', e.message); process.exitCode = 1; } finally { try { client.close(); } catch (_) {} }
})();
