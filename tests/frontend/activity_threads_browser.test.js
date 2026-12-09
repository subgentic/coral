// U3: the goal/task grouping, with readable decisions and personal words; on the shared row since task #22405 (a goal folds, its tasks' actions under them).
const assert=require('node:assert/strict');
const { touchTap } = require('./helpers/touch_tap');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.addScriptToEvaluateOnNewDocument({source:`localStorage.removeItem('coral-inbox-group-review-goal');localStorage.removeItem('coral-inbox-group-mode');localStorage.removeItem('coral-inbox-activity-group-mode');localStorage.removeItem('coral-inbox-task-open');localStorage.removeItem('coral-inbox-activity-filters');`});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','settings');
   await ev(`(()=>{const base={team:'alpha',actor:'operator',source:'local',goal_id:1,goal_title:'Ship <b>the release</b>',task_id:11,task_title:'Write the plan',item_kind:'question',asker:'Reviewer'};window.__activityRows=['approve','changes','deny','answer','dismiss'].map((action,i)=>({...base,id:10+i,action,title:'Object '+action,note:action==='answer'?'@Reviewer Yes, keep @Designer informed.':'My words for '+action,item_id:String(i+1),at:new Date(Date.now()-i*60000).toISOString()}));window.__activityRows.push({...base,id:30,team:'beta',title:'Different team',action:'approve',note:'Beta words',item_id:'30',at:new Date().toISOString()},{...base,id:31,task_id:null,title:'Goal-level object',action:'answer',note:'Goal words',item_id:'31',at:new Date().toISOString()},{...base,id:32,goal_id:null,task_id:null,title:'Legacy object',action:'dismiss',note:'Legacy words',item_id:'32',at:new Date().toISOString()});const real=window.fetch;window.fetch=(u,o)=>new URL(String(u),location.href).pathname==='/api/activity'?Promise.resolve(Response.json({actions:window.__activityRows,check:{intact:true,rows:8}})):real(u,o);window.switchNavTab('hub-inbox');return import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('activity'))})()`);
   await waitFor(`document.querySelectorAll('.activity-folder .al-row').length===8`,'ungrouped Activity rows');
   await waitFor(`document.querySelector('.al-visible-group > button')?.getClientRects().length>0`,'Activity Group by on the toolbar');
   await ev(`(async()=>{const L={none:'Day',goal:'Goal',task:'Goal & task'};const t0=Date.now();while(!document.querySelector('.al-visible-group [role=menu]:not([hidden])')){document.querySelector('.al-visible-group > button')?.click();if(Date.now()-t0>10000)throw new Error('the Group by menu did not open');await new Promise(r=>setTimeout(r,50));}[...document.querySelectorAll('.al-visible-group [role=menuitemcheckbox]')].find(b=>b.textContent.trim()===L['task']).click();return true})()`);
   await waitFor(`document.querySelectorAll('.activity-folder .al-subgroup-head').length===2`,'source-qualified task headings');
   // the shared row (task #22405, spec v5 section 8): a goal head folds its tasks and their actions and starts open; a task's actions are always drawn under it
   assert.equal(await ev(`document.querySelectorAll('.activity-folder .al-row:not(.al-group-head):not(.al-subgroup-head)').length`),8,'every action is drawn under its open goal; loose/legacy rows stay visible');
   assert.equal(await ev(`!!document.querySelector('.activity-folder .al-group-head b')`),false,'goal text never becomes HTML');
   const headings=await ev(`[...document.querySelectorAll('.activity-folder .al-group-head')].map(e=>e.querySelector('.ir-title').textContent.replace(/\\s+/g,' ').trim())`);
   assert.equal(headings.filter(t=>/^Ship <b>the release<\/b>/.test(t)).length,2,'same goal number in two teams never merges: '+JSON.stringify(headings));
   assert.ok(!headings.some(t=>/#\d/.test(t)),'a goal head has no #N in the Inbox (task #23888): '+JSON.stringify(headings));
   assert.ok(!headings.some(t=>/not tied to a goal/i.test(t))&&await ev(`(()=>{const r=[...document.querySelectorAll('.activity-folder .al-row')].find(n=>/Legacy object/.test(n.textContent));return !!r&&!r.closest('.ir-group')&&(r.dataset.depth||'0')==='0'})()`),'a row without a recorded goal is a row of its own among the goals, no "Not tied to a goal" group (task #23894): '+JSON.stringify(headings));
   const tap=async(index)=>{await ev(framesJs());const p=await ev(`(()=>{const b=document.querySelectorAll('.activity-folder .al-group-head [data-ir-ctl=fold]')[${index}];b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,h:r.height,w:r.width,hit:b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}})()`);assert.ok(p.hit&&(width!==390||p.h>=44&&p.w>=44),'on-screen goal fold target '+JSON.stringify(p));if(width===390)await touchTap(client, { x:p.x,y:p.y });else{await client.Input.dispatchMouseEvent({type:'mouseMoved',x:p.x,y:p.y});await client.Input.dispatchMouseEvent({type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});await client.Input.dispatchMouseEvent({type:'mouseReleased',x:p.x,y:p.y,button:'left',clickCount:1});}};
   const shown=`[...document.querySelectorAll('.activity-folder .al-row:not(.al-group-head):not(.al-subgroup-head)')].filter(r=>r.getClientRects().length).length`;
   await tap(0);await waitFor(`${shown}<8`,'the first goal shuts');
   assert.deepEqual(await ev(`[...document.querySelectorAll('.activity-folder .al-group-head [data-ir-ctl=fold]')].map(b=>b.getAttribute('aria-expanded'))`),['false','true'],'the other goal stays open');
   await tap(0);await waitFor(`${shown}===8`,'the goal opens again',5000,`({width:innerWidth,shown:${shown},heads:[...document.querySelectorAll('.activity-folder .al-group-head [data-ir-ctl=fold]')].map(b=>b.getAttribute('aria-expanded'))})`);
   if(process.env.CORAL_SCREENSHOT_DIR)require('node:fs').writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/activity-threads-'+width+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));
   assert.ok(await ev(`[...document.querySelectorAll('.activity-folder .al-group-head')].every(h=>{const first=h.nextElementSibling?.querySelector('.ir-row');return !first||h.getBoundingClientRect().bottom<=first.getBoundingClientRect().top+1})`),'group headings never cover their first row');
   const words=await ev(`document.querySelector('.activity-folder').textContent`);
   for(const label of ['Approved','Sent back','Denied','Answered','Dismissed'])assert.ok((await ev(`[...document.querySelectorAll('.activity-folder .ir-status')].map(e=>e.textContent.trim().replace(/^[\\u2713\\u21ba\\u21a9\\u2715\\u00d7]\\s*/, ''))`)).includes(label),label+' is a visible verdict word (the shared row\'s words, spec v5 section 12)');
   assert.ok(words.includes('My words for changes')&&words.includes('My words for deny')&&words.includes('My words for dismiss'),'personal words stay with decisions');
   assert.ok(words.includes('Yes, keep @Designer informed.')&&!words.includes('@Reviewer'),'answer formatting preserves other mentions');
   assert.ok(!(await ev(`document.querySelector('.activity-folder').textContent`)).includes('Waiting on you'),'decided rows never imply an unread request');
   await ev(`document.getElementById('inbox-activity-toggle').click();const e=document.getElementById('inbox-activity-decision');e.value='changes';e.dispatchEvent(new Event('change',{bubbles:true}));true`);
   await waitFor(`document.querySelectorAll('.activity-folder .al-row:not(.al-group-head):not(.al-subgroup-head)').length===1`,'Decision filter selects Asked for changes');
   assert.ok(await ev(`document.querySelector('.activity-folder .al-row:not(.al-group-head):not(.al-subgroup-head)').textContent.includes('My words for changes')`));
   assert.ok(await ev(`/^1 action$/.test(document.querySelector('.activity-folder .al-group-head .ir-context').textContent.trim())`),'counts reflect filtered rows');
   if(process.env.CORAL_SCREENSHOT_DIR)require('node:fs').writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/activity-decision-'+width+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));
   assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),'no horizontal overflow');
  }
  console.log('PASS Activity goal/task folds, source identity, Decision chips, words and filter at desktop/phone');
 }finally{await client.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
