// Group by in Activity (#14729): the toolbar's Group by menu (task #22405, mock v4) has None (the default: every record a row), Goal (one heading per goal, a task's records plain rows in it, and each row still names its task), Goal and task (a heading per task, as built). 1280 and 390 px. Derived from activity_threads_browser.
const assert=require('node:assert/strict');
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
   const open=()=>waitFor(`document.querySelector('.al-visible-group > button')?.getClientRects().length>0`,width+': Activity Group by on the toolbar');
   const set=v=>ev(`(async()=>{const L={none:'Day',goal:'Goal',task:'Goal & task'};const t0=Date.now();while(!document.querySelector('.al-visible-group [role=menu]:not([hidden])')){document.querySelector('.al-visible-group > button')?.click();if(Date.now()-t0>10000)throw new Error('the Group by menu did not open');await new Promise(r=>setTimeout(r,50));}[...document.querySelectorAll('.al-visible-group [role=menuitemcheckbox]')].find(b=>b.textContent.trim()===L['${v}']).click();return true})()`);
   await open();
   const opt=await ev(`(()=>{const b=document.querySelector('.al-visible-group > button');b.click();const items=[...document.querySelectorAll('.al-visible-group [role=menuitemcheckbox]')].map(x=>x.textContent.trim());b.click();return{label:b.getAttribute('aria-label'),options:items,h:Math.round(b.getBoundingClientRect().height)}})()`);
   assert.deepEqual(opt.options,['Day','Goal','Goal & task'],width+': three choices');assert.equal(opt.label,'Group by: Day',width+': Day by default, named on the button');assert.ok(width>760||opt.h>=44,width+': a phone target '+JSON.stringify(opt));
   assert.equal(await ev(`document.querySelectorAll('.activity-folder .al-group-head').length`),0,width+': None: no headings, the list as it was');
   await set('goal');await waitFor(`document.querySelectorAll('.activity-folder .al-group-head').length>=2`,width+': Goal: goal headings');
   assert.equal(await ev(`document.querySelectorAll('.activity-folder .al-subgroup-head').length`),0,width+': Goal: no task headings');
   assert.ok(await ev(`document.querySelectorAll('.activity-folder .al-row').length`)>=8,width+': Goal: the records are plain rows under their goal (not shut with a task)');
   assert.ok(await ev(`[...document.querySelectorAll('.activity-folder .al-row')].some(r=>[...r.querySelectorAll('a, button')].some(a=>/Write the plan/.test(a.getAttribute("aria-label")||a.textContent))||/Write the plan/.test(r.textContent))`),width+': Goal: a row still names its task');
   await set('task');await waitFor(`document.querySelectorAll('.activity-folder .al-subgroup-head').length===2`,width+': Goal and task: task headings');
   assert.equal(await ev(`localStorage.getItem('coral-inbox-activity-group-mode')`),'task',width+': kept in this browser, under Activity\'s own key (#22043)');
   await set('none');await waitFor(`document.querySelectorAll('.activity-folder .al-group-head').length===0`,width+': None again');
  }
  console.log('PASS Activity Group by: None, Goal, Goal and task, kept, at desktop and phone');
 }finally{await client.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
