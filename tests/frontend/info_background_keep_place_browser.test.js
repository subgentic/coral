// #27134: a background job beginning above the job being read must not move it.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Emulation.setDeviceMetricsOverride({width:1280,height:850,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  await ev(`(async()=>{
   const root=window.__coralStatic||'/static/';const {state}=await import(root+'state.js');
   document.getElementById('live-session-view').style.display='block';
   state.currentSession={type:'live',name:'Job reader',session_id:'place-jobs',agent_type:'claude',server:'local'};
   await(await import(root+'lazy_styles.js')).loadStyles('info_tab.css');
   const panel=document.getElementById('agentic-panel-info');document.body.append(panel);panel.classList.add('active');panel.style.cssText='display:block;position:fixed;top:100px;right:20px;width:420px;height:400px;overflow:auto;z-index:100';document.getElementById('info-tab-grid').hidden=false;document.body.dataset.dockOpen='1';
   window.__jobs=Array.from({length:10},(_,i)=>({id:i+1,command:'Job '+(i+1),status:'running',started_at:new Date(Date.now()-i*10000).toISOString(),has_output:false}));
   const old=window.fetch;window.fetch=(u,o)=>String(u).includes('/background-jobs')?Promise.resolve(new Response(JSON.stringify({jobs:window.__jobs,quality:'structured'}),{status:200})):old(u,o);
   window.__bg=await import(root+'info_background_jobs.js');await window.__bg.showBackgroundJobs({name:'Job reader',sid:'place-jobs',server:'local',current:()=>true,type:'claude'});return true;
  })()`);
  await waitFor(`!!document.getElementById('info-bg-row-5')`, 'job rows');
  await ev(`document.getElementById('info-bg-row-5').scrollIntoView({block:'center'});true`);await ev(framesJs(3));
  const b=await ev(`(()=>{const r=document.getElementById('info-bg-row-5').getBoundingClientRect();return {top:r.top,x:r.left+80,y:r.top+r.height/2}})()`);
  await client.Input.dispatchMouseEvent({type:'mouseMoved',x:b.x,y:b.y});
  await ev(`window.__jobs.unshift(...Array.from({length:3},(_,i)=>({id:100+i,command:'Arriving job '+i,status:'running',started_at:new Date(Date.now()+i*1000).toISOString(),has_output:false})));true`);
  await waitFor(`!!document.getElementById('info-bg-row-102')`, 'new jobs polled',12000);await ev(framesJs(3));
  const after=await ev(`document.getElementById('info-bg-row-5').getBoundingClientRect().top`);
  assert.ok(Math.abs(after-b.top)<=1,'read job stays within 1px: '+b.top+' -> '+after);
 }finally{await ev(`window.__bg?.clearBackgroundJobs();true`).catch(()=>{});await client.close()}
 console.log('PASS background job keeps its place through new jobs');
})().catch(e=>{console.error(e);process.exit(1)});
