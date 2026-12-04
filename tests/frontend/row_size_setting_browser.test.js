// #24290: v2.1.29 has no Row size UI; preserve the saved value without applying it.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady, framesJs } = require('./helpers/wait');
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const shot = require('./helpers/scene_shots')(Page, 'row-size');
 try {
  await Page.enable();
  await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-row-size','compact');document.addEventListener('DOMContentLoaded',()=>window.__rowAtReady=document.documentElement.getAttribute('data-row-size'));` });
  for (const width of [1280, 390, 844]) {
   await Emulation.setDeviceMetricsOverride({ width, height: width === 844 ? 390 : 900, deviceScaleFactor: 1, mobile: width !== 1280 });
   await Emulation.setTouchEmulationEnabled({ enabled: width !== 1280 });
   await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
   assert.equal(await ev('window.__rowAtReady'), 'normal', 'stored Compact is dormant before the first paint');
   assert.equal(await ev(`localStorage.getItem('coral-row-size')`), 'compact', 'stored preference survives');
   await ev(`window.showSettingsModal('general');true`);
   await waitFor(`!!document.querySelector('#settings-general-rows [data-key=text_size]')`, 'Appearance');
   await ev(framesJs(3));
   assert.equal(await ev(`document.querySelectorAll('[data-key=row_size], .row-size-control, [data-row-choice]').length`), 0, 'no picker in Settings or toolbars');
   for (const theme of ['dark', 'light']) {
    await ev(`document.documentElement.dataset.theme='${theme}'`); await ev(framesJs(3)); await shot(width + '-' + theme + '-settings');
   }
   await ev(`document.querySelector('#settings-modal').classList.remove('active');document.querySelector('#settings-modal').style.display='none';document.querySelector('#settings-modal').hidden=true`);
   await ev(`(() => { const real=window.fetch;window.fetch=(u,o)=>/\\/api\\/goals(\\?|$)/.test(String(u))?Promise.resolve(new Response(JSON.stringify({goals:[{id:364,board_id:'row-size-proof',title:'Ship the release',outcome:'Reviewed changes ship together',state:'active',driver:'Orchestrator',updated_at:'2026-12-04T16:00:00Z',rollup:{done:2,active:1,blocked:0,queued:1}}]}),{status:200,headers:{'Content-Type':'application/json'}})):real(u,o);return true;})()`);
   await ev(`window.switchNavTab('hub-inbox');true`);
   await waitFor(`document.querySelectorAll('.view-list-item').length > 3 || !!document.querySelector('.view-list select')`, 'Inbox folders');
   if (width === 1280) await ev(`document.querySelector('.view-list-item[data-key=goals]').click();true`);
   else await ev(`(() => {const s=document.querySelector('.view-list select');s.value='goals';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
   await waitFor(`!!document.querySelector('.goal-decision-title')`, 'Goals');
   await ev(framesJs(3));
   assert.equal(await ev(`document.querySelectorAll('.row-size-control,[data-row-choice],.row-size-toggle,.ir-modes .ir-mode-row').length`),0,'Goals has neither a toggle nor mode-enabled rows');
   const before = await ev(`document.querySelector('.goal-decision-title').getBoundingClientRect().height`);
   await ev(`window.dispatchEvent(new StorageEvent('storage',{key:'coral-row-size',newValue:'compact'}))`);
   assert.equal(await ev('document.documentElement.dataset.rowSize'),'normal','storage event does not activate Compact');
   assert.equal(await ev(`document.querySelector('.goal-decision-title').getBoundingClientRect().height`),before,'stored Compact leaves Goals unchanged');
   await ev(`document.querySelector('.goal-decision-toggle[aria-expanded=true]')?.click();true`);
   await ev(framesJs(3));
   for (const theme of ['dark','light']) { await ev(`document.documentElement.dataset.theme='${theme}'`);await ev(framesJs(3));await shot(width+'-'+theme+'-goals'); }
  }
  console.log('PASS no Row size anywhere; stored Compact preserved and dormant; Settings and Goals desktop/phone shots');
 } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
