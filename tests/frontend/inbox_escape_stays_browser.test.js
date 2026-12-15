// #26608: Escape on a page with nothing open never leaves the page. The Inbox went back to the agent view (saved_marks.js treated the whole Inbox as the Saved layer).
// Keyboard only: each Inbox folder with the focus on the page, a folder and the top tab; the Inbox search box; and the other top tabs. 1280 and 390.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {guardSettings} = require('./helpers/settings_guard');
const {coralReady, framesJs} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const guard=await guardSettings();
 try{
  assert.ok(process.env.CORAL_TEST_DATA_DIR,'isolated runner only');
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
  const Input=client.Input,S=`(window.__coralStatic||'/static/')`;
  const escape=async()=>{await Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await Input.dispatchKeyEvent({type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await ev(framesJs(6));};
  const nav=()=>ev(`document.body.getAttribute('data-nav-tab')`);
  const focusOn=sel=>ev(`(()=>{document.activeElement?.blur?.();const e=${sel};if(e)e.focus();return e?(e===document.body||document.activeElement===e):true;})()`);
  const bad=[];
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width<600});
   await ev(`window.switchNavTab('agents')`);await ev(framesJs(3));
   for(const g of ['needs','tasks','goals','activity','saved','artifacts']){
    for(const spot of ['document.body',`[...document.querySelectorAll('#inbox-nav-list .view-list-item')].find(e=>e.getClientRects().length)`,`document.getElementById('nav-tab-hub-inbox')`,`[...document.querySelectorAll('#inbox-view input[type="search"], .sidebar input[type="search"]')].find(e=>e.getClientRects().length)`]){
     await ev(`window.switchNavTab('hub-inbox')`);await waitFor(`document.body.getAttribute('data-nav-tab')==='hub-inbox'`,'inbox open',10000);
     await ev(`import(${S}+'inbox_tab.js').then(m=>m.selectInboxTab('${g}'))`);await ev(framesJs(6));
     await focusOn(spot);
     await escape();
     const at=await nav();if(at!=='hub-inbox')bad.push({width,g,spot:spot.slice(0,40),at});
    }
   }
   const tabs=await ev(`[...document.querySelectorAll('.top-nav-tabs .top-nav-tab')].filter(t=>!t.hidden&&t.getClientRects().length).map(t=>t.dataset.arg).filter(Boolean)`);
   for(const tab of tabs){
    await ev(`window.switchNavTab('${tab}')`);await waitFor(`document.body.getAttribute('data-nav-tab')==='${tab}'`,tab+' open',10000);await ev(framesJs(6));
    await focusOn('document.body');await escape();
    const at=await nav();if(at!==tab)bad.push({width,tab,at});
   }
  }
  assert.deepEqual(bad,[],'Escape with nothing open left the page');
  console.log('PASS inbox_escape_stays');
 }finally{await guard.restore?.();await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
