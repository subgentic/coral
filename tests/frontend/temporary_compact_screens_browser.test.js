// #24558: temporary screen override leaves the saved preference and phone layouts alone.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {connect}=require('./agent_view_harness'),{coralReady,framesJs}=require('./helpers/wait'),{BASE}=require('./test_base');
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
const shot=async n=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,n+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 await Page.addScriptToEvaluateOnNewDocument({source:`(()=>{localStorage.removeItem('coral-row-size');localStorage.setItem('coral-theme','light');const real=fetch,json=b=>Promise.resolve(Response.json(b)),at=new Date().toISOString();window.fetch=(u,o)=>{const p=new URL(String(u),location.href).pathname;
 if(p==='/api/skills')return json({skills:[{id:'a'.repeat(32),name:'Project checks',description:'Run the project checks before submitting a change.',version:1,status:'approved',publisher_agent:'Builder',created_at:at}]});
 if(p==='/api/resources')return json({resources:[{name:'Browser checks',slots:2,machine:'Test computer',holders:[{id:1,agent:'Builder',project:'test-team',enqueued_at:at,lease_until:new Date(Date.now()+600000).toISOString()}],queue:[{id:2,agent:'Reviewer',project:'test-team',enqueued_at:at}]}]});
 if(p==='/api/scheduled/jobs')return json({jobs:[{id:1,name:'Daily project checks',prompt:'Run the project checks.',timezone:'UTC',agent_type:'claude',enabled:1,cron_expr:'0 9 * * *',next_fire_at:'2026-12-06T09:00:00Z'}]});
 if(p==='/api/resource-spread')return json({boxes:[{box:'Test computer',slots:2,held:1,runs:4,test_runs:3}],boxes_used:1,long_waits:[],fallbacks:[]});
 if(p==='/api/workflows')return json({workflows:[]});return real(u,o);};})()`});
 for(const width of [1280,390]){
  await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  for(const [tab,root]of [['skills','#skills-view'],['queue','#queue-tab-body'],['automations','#group-table-view']]){
   await ev(`window.switchNavTab('${tab}');true`);await waitFor(`!!document.querySelector('${root} .dt-row-modes .dt-row')`,'rows for '+tab,15000);await ev(framesJs(3));
   const mode=await ev(`document.querySelector('${root} .dt-row-modes').classList.contains('dt-mode-normal')`);
   if(!process.env.COMPACT_BASELINE)assert.equal(mode,width===390,tab+': compact on desktop, existing normal phone mode');
   assert.equal(await ev(`document.documentElement.dataset.rowSize`),'normal','global stays Normal');
   assert.equal(await ev(`localStorage.getItem('coral-row-size')`),null,'preference untouched');await shot(tab+'-'+width);
   await ev(`document.documentElement.dataset.rowSize='compact';true`);await ev(framesJs(2));
   if(!process.env.COMPACT_BASELINE)assert.equal(await ev(`document.querySelector('${root} .dt-row-modes').classList.contains('dt-mode-normal')`),width===390,'saved Compact still keeps phone layout');
   await ev(`document.documentElement.dataset.rowSize='normal';true`);await ev(framesJs(2));
  }
  await ev(`history.pushState(null,'','/queue?view=spread');dispatchEvent(new PopStateEvent('popstate'));true`);await waitFor(`!!document.querySelector('#queue-tab-body .dt-number-modes .dt-row')`,'Spread numeric rows',15000);await ev(framesJs(2));
  if(!process.env.COMPACT_BASELINE)assert.equal(await ev(`document.querySelector('#queue-tab-body .dt-number-modes').classList.contains('dt-number-normal')`),width===390,'Spread uses same override');
  await ev(`window.switchNavTab('docs');true`);
  if(width===1280){await waitFor(`!!document.querySelector('#group-table-view .dt-row-modes.dt-mode-normal')`,'Docs follows Normal',15000);await ev(`document.documentElement.dataset.rowSize='compact';true`);await waitFor(`!!document.querySelector('#group-table-view .dt-row-modes:not(.dt-mode-normal)')`,'Docs follows Compact',10000);}
 }
 console.log('PASS temporary screen override; preference and other screens preserved; phone unchanged');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exit(1);});
