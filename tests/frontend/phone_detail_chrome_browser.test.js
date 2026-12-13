// Proposal 8: drilled-in goal/task pages reclaim navigation and redundant actions.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const {TOUCH_AREA}=require('./helpers/touch_area');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const board='detail-chrome-'+Date.now().toString(36);
 const api=(method,path,body)=>ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,body:await r.json()}))`);
 const load=async(path,width)=>{await Emulation.setDeviceMetricsOverride({width,height:width===360?780:844,deviceScaleFactor:1,mobile:false});await Page.navigate({url:BASE+path});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');};
 const shot=require('./helpers/browser_shot')(Page);
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Page.addScriptToEvaluateOnNewDocument({source:`(()=>{const real=window.fetch;window.fetch=(u,o)=>String(u).includes('/api/system/auth-status')?Promise.resolve(new Response(JSON.stringify({strict_local_auth:true,password_set:true,authenticated:true}),{headers:{'Content-Type':'application/json'}})):real(u,o);})()`});await load('/',390);
  await api('POST',`/api/board/${board}/subscribe`,{subscriber_id:'orch',job_title:'Orchestrator'});
  const g=await api('POST',`/api/board/${board}/goals`,{subscriber_id:'Operator',title:'Phone screens give content the space',outcome:'Compact buttons and headers',done_when:'The content fits both phone sizes'});assert.equal(g.status,201);
  const goal=g.body.id;await api('PATCH',`/api/board/${board}/goals/${goal}`,{subscriber_id:'Operator',state:'active'});
  const t=await api('POST',`/api/board/${board}/tasks`,{created_by:'orch',title:'Build the compact detail screens',body:'Keep the description readable.',assigned_to:'orch',goal_id:goal,priority:'high'});assert.ok(t.status<300);const task=t.body.id||t.body.task.id;
  for(const width of [390,360,640,1280]){
   await load(`/inbox/goals/${board}/${goal}`,width);
   await waitFor(`!!document.querySelector('#inbox-page .goal-head-actions')`,'goal detail');
   if(width<640){
    await waitFor(`getComputedStyle(document.querySelector('#inbox-page #goals-detail-title'),'::before').content.includes('Goal #')`,'single-line Goal header');
    const geo=await ev(`(()=>{const root=document.querySelector('#inbox-page'),row=root.querySelector('.goal-back-row'),b=row.getBoundingClientRect();return {height:b.height,label:getComputedStyle(root.querySelector('#goals-detail-title'),'::before').content.replaceAll(String.fromCharCode(34),''),nav:getComputedStyle(document.querySelector('.phone-nav')).display,overflow:document.documentElement.scrollWidth>innerWidth};})()`);
    assert.equal(geo.label,`Goal #${goal}`);assert.ok(geo.height<=56,JSON.stringify(geo));assert.equal(geo.nav,'none');assert.equal(geo.overflow,false);
    const hit=await ev(`([...document.querySelectorAll('#inbox-page .goal-head-actions > button,#inbox-page .goal-head-actions .task-more-btn,#inbox-page .goals-back')].filter(e=>e.getClientRects().length)).map(e=>(${TOUCH_AREA})(e))`);assert.ok(hit.every(t=>t.w>=44&&t.h>=44),JSON.stringify(hit));
    await ev(`document.querySelector('#inbox-page .goal-head-actions .task-more-btn').click()`);await waitFor(`!document.querySelector('#inbox-page .task-more-menu').hidden`,'goal More');
    assert.ok(await ev(`[...document.querySelectorAll('#inbox-page .task-more-menu button')].some(b=>b.textContent==='Mark done'&&b.getClientRects().length)`),'Mark done remains in More');
    await ev(`document.querySelector('#inbox-page .task-more-btn').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await waitFor(`document.activeElement===document.querySelector('#inbox-page .task-more-btn')`,'Escape restores goal More');
    await ev(`document.querySelector('#inbox-page .task-more-btn').click()`);await waitFor(`!document.querySelector('#inbox-page .task-more-menu').hidden`,'reopen goal More');
    await ev(`[...document.querySelectorAll('#inbox-page .task-more-menu button')].find(b=>b.textContent==='Mark done').click()`);await waitFor(`!!document.querySelector('.goals-close-dialog[open]')`,'Mark done opens the close dialog');
    await ev(`[...document.querySelectorAll('.goals-close-dialog button')].find(b=>b.textContent==='Cancel').click()`);await waitFor(`!document.querySelector('.goals-close-dialog') && document.activeElement===document.querySelector('#inbox-page .task-more-btn')`,'close dialog returns to visible More');
    await ev(`document.activeElement?.blur()`);await shot('detail-goal-'+width);
   }else assert.ok(await ev(`document.querySelector('#inbox-page .goals-close').getClientRects().length>0`),'desktop keeps Mark done');
   await load(`/team/${board}/tasks/${task}`,width);await waitFor(`!!document.querySelector('#team-task-title')`,'task detail');await waitFor(`!!document.querySelector('.team-task-page .goals-pinbar > .btn-primary')?.getClientRects().length`,'task action bar ready');
   if(width<640){
    await waitFor(`getComputedStyle(document.querySelector('.phone-nav')).display==='none'`,'task hides global nav');
    const jump=await ev(`(()=>{const b=document.querySelector('.task-jump-btn');return {text:b.innerText,hit:(${TOUCH_AREA})(b),name:getComputedStyle(document.querySelector('.task-jump-name')).display,overflow:document.documentElement.scrollWidth>innerWidth};})()`);
    assert.match(jump.text,/orch/);assert.doesNotMatch(jump.text,/Jump to agent/);assert.ok(jump.hit.w>=44&&jump.hit.h>=44);assert.equal(jump.name,'none');assert.equal(jump.overflow,false);
    await ev(`document.activeElement?.blur()`);await shot('detail-task-'+width);
    await ev(`window.__detailJump=null;window.switchNavTab=()=>{};window.selectLiveSession=(...args)=>{window.__detailJump=args;};document.querySelector('.task-jump-btn').click()`);
    assert.equal(await ev(`window.__detailJump?.[0]`),'orch','inline assignment still opens the assigned agent');
   }else assert.equal(await ev(`document.querySelector('.task-jump-btn').innerText`),'Jump to agent','desktop keeps jump button');
  }
  await load(`/inbox/goals/${board}/${goal}`,1280);
  await waitFor(`!!document.querySelector('#inbox-page .goal-head-actions')`,'desktop goal before resize');
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:false});
  await waitFor(`document.body.classList.contains('phone-detail-active') && getComputedStyle(document.querySelector('#goals-detail-title'),'::before').content.includes('Goal #')`,'open desktop goal compacts on resize');
  await load('/',390);
  await waitFor(`!document.body.classList.contains('phone-detail-active')`,'leaving detail restores global navigation');
  console.log('PASS compact goal/task detail chrome at 390/360 and unchanged desktop');
 }finally{await api('DELETE',`/api/board/${board}`).catch(()=>{});await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
