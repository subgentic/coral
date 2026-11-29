// U4 (#14444): the story under a task in Activity: each task heading's ⋯ menu has Story (shut by default, its own state, independent of the task's actions; on the shared row since task #22405); on, a row under the heading reads GET /api/thread for that team and task. 1280 and 390 px, real clicks; /api/thread is answered by the page.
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
   await ev(`(() => { const prev = window.fetch.bind(window), at = n => new Date(Date.now() - n * 60000).toISOString(); window.__threadCalls = []; const E = [
       { kind: 'task_event', id: 'e1', event: 'created', at: at(90) }, { kind: 'ask', id: 'a1', asker: 'Reviewer', line: 'Which plan do you prefer?', state: 'answered', at: at(80) },
       { kind: 'file', id: 'f1', name: 'plan.md', by: 'Reviewer', state: 'approved', at: at(70) }, { kind: 'decision', id: 'd1', action: 'approve', actor: 'operator', item_kind: 'file', title: 'plan.md', note: '', at: at(60) },
       { kind: 'reply', id: 'r1', from: 'Reviewer', text: 'Thanks, merging', at: at(30) }, { kind: 'task_event', id: 'e2', event: 'done', at: at(10) } ];
       window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname !== '/api/thread') return prev(url, opts); window.__threadCalls.push(u.search); return Promise.resolve(Response.json({ entries: [...E].reverse(), more: false, cursor: '' })); }; return true; })()`);
   const tapAt=async p=>{if(width===390)await touchTap(client, { x:p.x,y:p.y });else{await client.Input.dispatchMouseEvent({type:'mouseMoved',x:p.x,y:p.y});await client.Input.dispatchMouseEvent({type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});await client.Input.dispatchMouseEvent({type:'mouseReleased',x:p.x,y:p.y,button:'left',clickCount:1});}};
   // the shared row (task #22405): a task's Story is an item in its row's ⋯ menu, under the goal's fold; the task's actions are always drawn under it (spec v5 section 8)
   const more=async(index)=>{await ev(`document.querySelectorAll('.activity-folder .al-subgroup-head')[${index}].scrollIntoView({block:'center'});true`);await ev(framesJs(8));
     const row=await ev(`(()=>{const r=document.querySelectorAll('.activity-folder .al-subgroup-head')[${index}].getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+12}})()`);
     if(width!==390){await client.Input.dispatchMouseEvent({type:'mouseMoved',x:row.x,y:row.y});await ev(framesJs(4));} // at a mouse the ⋯ shows on the row's hover
     return ev(`(()=>{const tr=document.querySelectorAll('.activity-folder .al-subgroup-head')[${index}],b=tr.querySelector('.ir-more'),r=b.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,h:Math.round(r.height),w:Math.round(r.width),inView:r.right<=innerWidth&&r.left>=0&&r.width>0,hit:b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}})()`);};
   const pick=async(index,word)=>{const b=await more(index);assert.ok(b.inView&&b.hit&&(width!==390||b.h>=44&&b.w>=44),`the task's ⋯ is on screen${width===390?' and a 44 px target':''}: `+JSON.stringify(b));await tapAt(b);
     await waitFor(`[...document.querySelectorAll('.activity-folder .al-subgroup-head')[${index}].parentElement.querySelectorAll('[role=menu]:not([hidden]) .menu-item')].some(m=>m.textContent.trim()===${JSON.stringify(word)})`,`the ⋯ menu offers ${word}`);
     const m=await ev(`(()=>{const it=[...document.querySelectorAll('[role=menu]:not([hidden]) .menu-item')].find(m=>m.textContent.trim()===${JSON.stringify(word)});it.scrollIntoView({block:'nearest'});const r=it.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);await tapAt(m);};
   assert.equal(await ev(`[...document.querySelectorAll('.activity-folder .al-subgroup-head')].filter(t=>!!t.querySelector('.ir-more')).length`),2,'each task heading has its ⋯ menu');
   assert.equal(await ev(`document.querySelectorAll('.activity-folder .thread-story').length`),0,'no story until it is asked for');
   const acts=await ev(`document.querySelectorAll('.activity-folder .al-row:not(.al-group-head):not(.al-subgroup-head)').length`);
   assert.equal(acts,8,'every action is drawn under its open goal');
   await pick(0,'Story');
   await waitFor(`!!document.querySelector('.activity-folder .thread-story .thread-list li')`,'the story is read and drawn under the heading',10000);
   const story=await ev(`(()=>{const head=document.querySelector('.activity-folder .al-story-row')?.previousElementSibling,items=[...document.querySelectorAll('.activity-folder .thread-list li')].map(li=>li.textContent.replace(/\\s+/g,' ').trim());return{rowIsStory:!!head&&head.classList.contains('al-subgroup-head'),items,calls:window.__threadCalls,acts:document.querySelectorAll('.activity-folder .al-row:not(.al-group-head):not(.al-subgroup-head)').length,scroll:document.documentElement.scrollWidth-document.documentElement.clientWidth}})()`);
   assert.ok(story.rowIsStory,'the story is a row right under its task heading');
   assert.equal(story.acts,acts,'the story is independent of the actions: the task\'s actions are all still drawn');
   assert.equal(story.items.length,6,'six entries: '+JSON.stringify(story.items));
   assert.ok(/Task created/.test(story.items[0])&&/Task done/.test(story.items[5]),'oldest first, ending on Task done: '+JSON.stringify([story.items[0],story.items[5]]));
   assert.ok(story.items.some(t=>/Approved/.test(t)&&/plan\.md/.test(t)),'your decision is in the story');
   assert.ok(story.calls.some(s=>/team=alpha/.test(s)&&/task=11/.test(s)&&/order=desc/.test(s)),'the read names the row\'s team and task: '+JSON.stringify(story.calls));
   assert.ok(story.scroll<=0,'no sideways scroll');
   if(process.env.CORAL_SCREENSHOT_DIR)require('node:fs').writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/activity-story-'+width+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));
   // Hide story shuts the story alone; the actions stay
   const idx=await ev(`[...document.querySelectorAll('.activity-folder .al-subgroup-head')].findIndex(t=>t.nextElementSibling?.classList.contains('al-story-row'))`);
   await pick(idx,'Hide story');
   await waitFor(`!document.querySelector('.activity-folder .thread-story')`,'Hide story shuts the story');
   assert.equal(await ev(`document.querySelectorAll('.activity-folder .al-row:not(.al-group-head):not(.al-subgroup-head)').length`),acts,'and leaves the actions drawn');
  }
  console.log('PASS Activity: the story under a task, its own Story control, the read for that team and task, at desktop and phone');
 }finally{await client.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
