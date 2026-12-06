// #24643: Hub question image picker follows source kind and the strict account capability.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');
(async () => {
 const {client, Page, Emulation, ev, waitFor, PRELOAD, install} = await connect();
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
  await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.openAskDialog({server:'local',board:'release',kind:'ask',id:41,asker:'Lead',text:'Local question'},()=>{}))`);
  assert.equal(await ev(`!!document.querySelector('dialog.inbox-ask-dialog[open] .ac-add-image')`),true,'local board picker unchanged');
  await ev(`document.querySelector('dialog.inbox-ask-dialog[open]').close();true`);
  await setupHubWorld({client,Page,Emulation,width:390,height:844,mobile:true,inbox:'native',needs:true});
  // Each navigation resets account_info's shared promise. Override the account before startup reads it.
  await Page.addScriptToEvaluateOnNewDocument({source:`(()=>{const real=window.fetch;window.fetch=(u,o)=>new URL(String(u),location.href).pathname==='/api/account'?Promise.resolve(Response.json({...JSON.parse(sessionStorage.getItem('imageAccount')||'{}'),artifacts_tab:true,needs_native:true})):real(u,o);})();`});
  for (const [flag,kind,want] of [[null,'agent',true],[true,'ask',true],[null,'ask',false],[false,'ask',false],['true','ask',false]]) {
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev,'startup','settings');
   // Set the next document's capability before its one account read.
   await ev(`sessionStorage.setItem('imageAccount',${JSON.stringify(JSON.stringify(flag===null?{}:{ask_images:flag}))});true`);
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev,'startup','settings');
   await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.openAskDialog({server:'m2',board:'release',kind:${JSON.stringify(kind)},id:41,session_id:'test-agent',asker:'Lead',text:'Please review this picture',at:new Date().toISOString()},()=>{}))`);
   await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`,'question opened');
   const shown=await ev(`!!document.querySelector('dialog.inbox-ask-dialog[open] .ac-add-image')`);
   if(process.env.CORAL_SCREENSHOT_DIR && kind==='agent'){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/hub-agent-question.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
   assert.equal(shown,want,`Hub ${kind} ask_images=${JSON.stringify(flag)}`);
   await ev(`document.querySelector('dialog.inbox-ask-dialog[open]').close();true`);
  }
  console.log('PASS Hub agent images, strict board account capability true/absent/false/string');
 } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
