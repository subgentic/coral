const assert = require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const BASE=require('./test_base').BASE;
const {removeBoards}=require('./helpers/board_cleanup');
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect({phoneView:'teams'});
 const shot=require('./helpers/browser_shot')(Page);
 const TEAM='coral-go-team';
 try {
  await Page.enable();
  await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD+`\nlocalStorage.setItem('coral-phone-agents-view','agents');(()=>{const f=window.fetch;window.fetch=(u,o)=>String(u?.url||u).includes("/api/system/auth-status")?Promise.resolve(new Response(JSON.stringify({authenticated:true,password_set:true,strict_local_auth:true,local:true}),{status:200,headers:{"Content-Type":"application/json"}})):f(u,o);})();`});
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await Emulation.setTouchEmulationEnabled({enabled:true});
  await Page.navigate({url:BASE});await Page.loadEventFired();await install();
  await ev(`(()=>{for(const k of Object.keys(localStorage))if(/^coral-(phone-team-open|sleeping-expanded):/.test(k))localStorage.removeItem(k);const m=window.__m;for(const id of Object.keys(m.agents))delete m.agents[id];for(const team of ['${TEAM}','coral-windows-team'])for(const [i,name] of ['Orchestrator','Lead Dev','DevOps','Reviewer'].entries())m.add(team+i,name,3,{board_project:team,display_name:name,board_is_orchestrator:i===0,sleeping:i===3});m.add('solo','Solo Research',3,{display_name:'Solo Research',sleeping:false});T.state.liveSessions=Object.values(m.agents).map(a=>({...m.entry(a),board_task:a.display_name==='Lead Dev'?{id:812,title:'Check release build'}:null,summary:a.board_project?'Walk the phone UI.':'Compare phone navigation.',last_activity:new Date(Date.now()-60000).toISOString()}));T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
  await waitFor("document.querySelector('[data-phone-teams]')",'phone home',5000);
  assert.equal(await ev("document.querySelectorAll('[data-on-click=phone-teams-mode]').length"),0,'no Agents switch, even with a saved preference');
  const list="document.querySelector('#mobile-session-list')";
  const team=list+".querySelector('.desktop-team-row')";
  await waitFor(list+".innerText.includes('Projects') && "+team+"?.innerText.includes('1 on a task')",'Teams and Projects',5000);
  await ev(team+".querySelector('.desktop-team-fold').click();true");
  await waitFor(team+".innerText.includes('Check release build')",'task title',5000);
  for(const theme of ['dark','light']){
   await require("./helpers/contrast").setTheme(ev,theme);
   assert.equal(await ev(team+".querySelector('.session-group-item').dataset.sessionId"),TEAM+'0');
   assert.match(await ev(team+'.innerText'),/#812/);
   assert.equal(await ev(list+'.scrollWidth <= innerWidth'),true);
   const buttons=await ev("[..."+team+".querySelectorAll('.desktop-team-fold,.desktop-team-open-page,.sidebar-kebab-btn')].map(b=>[b.offsetWidth,b.offsetHeight])");
   assert.ok(buttons.length>=5&&buttons.every(([w,h])=>w>=44&&h>=44),JSON.stringify(buttons));
   await shot('phone-teams-home-'+theme);
  }
 }finally{await removeBoards(ev,[TEAM,'coral-windows-team']);await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
