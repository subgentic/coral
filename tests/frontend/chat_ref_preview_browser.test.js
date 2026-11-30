// #22807: approved task/goal hover card and phone sheet; real delegated chat links.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect(), shot=sceneShots(Page);
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(async()=>{const real=fetch;window.__previewReads=[];window.fetch=(url,opts)=>{const u=new URL(String(url),location.href);const json=(d,status=200)=>Promise.resolve(new Response(JSON.stringify(d),{status,headers:{'Content-Type':'application/json'}}));if(u.pathname.startsWith('/api/board/preview-team/')){window.__previewReads.push(u.pathname);if(u.pathname.endsWith('/tasks/99999'))return json({},404);if(u.pathname.endsWith('/messages/all'))return json([{id:1,content:'Round one approved; waiting on design.',created_at:new Date().toISOString()}]);if(u.pathname.endsWith('/goals/301'))return json({id:301,title:'Coral Live: a public, read-only live link',state:'active',done_when:'Shows the team roster within thirty seconds.',rollup:{done:4,active:5}});return json({id:22678,board_id:'preview-team',title:'Mock: Saved page rows',status:'review_pending',priority:'high',assigned_to:'UI/UX',goal_id:301,goal_title:'Coral Live',body:'First body lines without notes.',updated_at:new Date().toISOString(),workflow:{review_rounds:[{reviewers:[{state:'approved'},{state:'pending'},{state:'pending'}]}]}});}return real(url,opts);};const root=document.createElement('div');root.id='preview-scene';root.style.cssText='position:fixed;inset:0;padding:30px;z-index:100;background:var(--bg-primary);overflow:auto';root.textContent='One reviewer approved task #22678 for goal #301; task #99999 is unavailable.';document.body.append(root);(await import((window.__coralStatic||'/static/')+'chat_task_refs.js')).linkTaskRefs(root,'preview-team','local');return true;})()`);
   const link=`document.querySelector('#preview-scene [data-id="22678"]')`;
   if(width===1280)await ev(`${link}.focus();window.__previewStart=performance.now();true`);else await ev(`${link}.click();true`);
   await waitFor(`!!document.querySelector('.ref-preview')`,'preview opens from actual link');
   if(width===1280)assert.ok(await ev(`performance.now()-window.__previewStart>=350`),'focus opens after the400ms delay');
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('Mock: Saved page rows')`,'task data rendered');
   assert.ok(await ev(`(()=>{const c=document.querySelector('.ref-preview');return /In review/.test(c.textContent)&&/High/.test(c.textContent)&&/UI\\/UX/.test(c.textContent)&&/1 of 3 approved/.test(c.textContent)&&c.querySelector('.ref-preview-open')&&c.querySelector('.ref-preview-copy');})()`),'same task fields, review counts and actions');
   assert.ok(await ev(`!location.href.includes('22678')`),'opening preview does not navigate');
   assert.equal(await ev(`getComputedStyle(document.querySelector('.ref-preview-pill')).borderRadius`),'999px','approved mock pill radius');
   if(width===390){assert.equal(await ev(`getComputedStyle(document.querySelector('.ref-preview-sheet')).borderTopLeftRadius`),'16px','approved mock sheet radius');assert.equal(await ev(`getComputedStyle(document.querySelector('.ref-preview-grab')).borderRadius`),'2px','approved mock grab radius');}

   for(const theme of ['dark','light']) {await ev(`document.documentElement.dataset.theme='${theme}';true`);await shot(`chat-ref-preview-${width}-${theme}`);assert.ok(await ev(`(()=>{const r=document.querySelector('.ref-preview').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1;})()`),'card fits '+width+' '+theme);}
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await waitFor(`!document.querySelector('.ref-preview')`,'Escape closes preview');
   if(width===1280)assert.ok(await ev(`document.activeElement===${link}`),'Escape preserves link focus');
   await ev(`document.querySelector('#preview-scene [data-id="301"]').${width===390?'click':'focus'}();true`);
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('4 of 9 tasks done')`,'goal rollup');
   assert.ok(await ev(`!document.querySelector('.ref-preview-copy')&&document.querySelector('.ref-preview-open').textContent==='Open goal'`),'goal has only Open goal');
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await ev(`document.querySelector('#preview-scene [data-id="99999"]').${width===390?'click':'focus'}();true`);
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('This task is unavailable.')`,'unavailable state');
  }
 } finally {await client.close();}
 console.log('PASS task and goal previews: delayed keyboard focus, phone tap, fields, actions, geometry, Escape and unavailable state');
})().catch(e=>{console.error(e);process.exitCode=1;});
