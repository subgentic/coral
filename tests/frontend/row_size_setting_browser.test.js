// #24237: Appearance is the only Row size control; a saved mode applies before paint.
const assert=require('node:assert/strict');const {connect}=require('./agent_view_harness');const {BASE}=require('./test_base');const {coralReady}=require('./helpers/wait');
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
 await ev(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
 await ev(`document.querySelector('#settings-modal [data-row-choice=compact]').focus()`);
 assert.equal(await ev('document.activeElement.dataset.rowChoice'),'compact',`${width}: keyboard starts on Compact`);await client.Input.dispatchKeyEvent({type:'keyDown',key:'ArrowLeft'});await client.Input.dispatchKeyEvent({type:'keyUp',key:'ArrowLeft'});
  assert.equal(await ev('document.activeElement.dataset.rowChoice'),'normal',`${width}: ArrowLeft focuses Normal`);assert.equal(await ev(`localStorage.getItem('coral-row-size')`),null,'Normal is the default');
 }
 console.log('PASS Row size Appearance-only, saved mode before paint, keyboard/default and no toolbar toggle');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
