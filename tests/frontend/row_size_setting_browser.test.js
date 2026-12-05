// #24237: Appearance is the only Row size control; a saved mode applies before paint.
const assert=require('node:assert/strict');const {connect}=require('./agent_view_harness');const {BASE}=require('./test_base');const {coralReady,framesJs}=require('./helpers/wait');
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 await Page.addScriptToEvaluateOnNewDocument({source:`document.addEventListener('DOMContentLoaded',()=>window.__rowAtReady=document.documentElement.dataset.rowSize)`});
 for(const width of [1280,390,844]){
  await Emulation.setDeviceMetricsOverride({width,height:width===844?390:900,deviceScaleFactor:1,mobile:width!==1280});await Emulation.setTouchEmulationEnabled({enabled:width!==1280});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  await ev(`window.showSettingsModal('general');true`);await waitFor(`document.querySelectorAll('#settings-modal [data-key=row_size] [role=radio]').length===2`,'Appearance Row size');
  assert.equal(await ev(`document.querySelectorAll('.row-size-toggle').length`),0,'no toolbar toggle');
  assert.ok(await ev(`(()=>{const keys=[...document.querySelectorAll('#settings-general-rows .sv-row')].map(r=>r.dataset.key);return keys.indexOf('row_size')===keys.indexOf('text_size')+1;})()`),'under Text size');
  await ev(`document.querySelector('#settings-modal [data-row-choice=normal]').click();document.querySelector('#settings-modal [data-row-choice=compact]').click()`);
  assert.equal(await ev(`localStorage.getItem('coral-row-size')`),'compact');assert.equal(await ev('document.documentElement.dataset.rowSize'),'compact');
  await Page.reload();await Page.loadEventFired();await install();await coralReady(ev);assert.equal(await ev('window.__rowAtReady'),'compact','saved mode at DOM ready');
  await ev(`window.showSettingsModal('general');true`);await waitFor(`!!document.querySelector('#settings-modal [data-row-choice=compact]')`,'picker after reload');
  await waitFor(`document.querySelector('#settings-modal [data-row-choice=compact]')?.checkVisibility()`,'visible picker after reload');
 await ev(framesJs(2));
 await ev(`document.querySelector('#settings-modal [data-row-choice=compact]').focus()`);
 assert.equal(await ev('document.activeElement.dataset.rowChoice'),'compact',`${width}: keyboard starts on Compact`);await client.Input.dispatchKeyEvent({type:'keyDown',key:'ArrowLeft'});await client.Input.dispatchKeyEvent({type:'keyUp',key:'ArrowLeft'});
  assert.equal(await ev('document.activeElement.dataset.rowChoice'),'normal',`${width}: ArrowLeft focuses Normal`);assert.equal(await ev(`localStorage.getItem('coral-row-size')`),null,'Normal is the default');
  // task #24396 (the Orchestrator's ruling on #24443): Goals follows the shared modes from Appearance; no toolbar has a Row size toggle of its own (#24290)
  await ev(`document.querySelector('#settings-modal').classList.remove('active');document.querySelector('#settings-modal').style.display='none';true`);
  await ev(`(()=>{const real=window.fetch;window.fetch=(u,o)=>/\\/api\\/goals(\\?|$)/.test(String(u))?Promise.resolve(new Response(JSON.stringify({goals:[{id:364,board_id:'row-size-proof',title:'Ship the release',outcome:'x',state:'active',driver:'Orchestrator',updated_at:'2026-12-04T16:00:00Z',rollup:{done:2,active:1,blocked:0,queued:1}}]}),{status:200,headers:{'Content-Type':'application/json'}})):real(u,o);return true;})()`);
  await ev(`window.switchNavTab('hub-inbox');true`);await waitFor(`document.querySelectorAll('.view-list-item').length>3||!!document.querySelector('.view-list select')`,'Inbox folders');
  if(width===1280)await ev(`document.querySelector('.view-list-item[data-key=goals]').click();true`);else await ev(`(()=>{const s=document.querySelector('.view-list select');s.value='goals';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
  await waitFor(`!!document.querySelector('.goal-decision-title')&&!!document.querySelector('.inbox-folder-toolbar')`,'Goals');
  assert.equal(await ev(`document.querySelectorAll('.inbox-folder-toolbar .row-size-toggle,.inbox-folder-toolbar .row-size-control,.inbox-folder-toolbar [data-row-choice],.list-bar .row-size-toggle').length`),0,'no Row size toggle in the Goals toolbar (#24290, task #24396)');
 }
 console.log('PASS Row size Appearance-only, saved mode before paint, keyboard/default and no toolbar toggle');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
