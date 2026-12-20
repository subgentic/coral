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
  await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD+`\nlocalStorage.setItem('coral-group-task','true');localStorage.setItem('coral-phone-agents-view','agents');(()=>{const f=window.fetch;window.fetch=(u,o)=>String(u?.url||u).includes("/api/system/auth-status")?Promise.resolve(new Response(JSON.stringify({authenticated:true,password_set:true,strict_local_auth:true,local:true}),{status:200,headers:{"Content-Type":"application/json"}})):f(u,o);})();`});
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await Emulation.setTouchEmulationEnabled({enabled:true});
  await Page.navigate({url:BASE});await Page.loadEventFired();await install();
  await require('./helpers/wait').coralReady(ev,'startup','liveListLoaded','settings');
  await ev(`(()=>{
   const m=window.__m;
   for(const id of Object.keys(m.agents)) delete m.agents[id];
   for(const team of ['${TEAM}','coral-windows-team']){
    for(const [i,name] of ['Orchestrator','Lead Dev','DevOps','QA','Reviewer'].entries()){
     m.add(team+i,name,3,{board_project:team,display_name:name,board_is_orchestrator:i===0,sleeping:i===4});
    }
   }
   m.add('solo','Solo Research',3,{display_name:'Solo Research',sleeping:false});
   T.state.settings.pinned_agents=JSON.stringify([{team:'${TEAM}',id:'${TEAM}2-id'}]);
   // A background live-list refresh must see the same tasks and messages.
   const entry=m.entry.bind(m);
   m.entry=a=>({...entry(a),
    board_task:a.name==='${TEAM}1'?{id:812,title:'Check release build'}:null,
    working:a.display_name==='Lead Dev',staleness_seconds:1,
    last_message:{role:'assistant',text:'Checking the release notes.'}
   });
   T.state.liveSessions=Object.values(m.agents).map(a=>m.entry(a));
   T.render.renderLiveSessions(T.state.liveSessions);
   return true;
  })()`);
  await waitFor("document.querySelector('[data-phone-teams]')",'phone home',5000);
  assert.equal(await ev("document.querySelectorAll('[data-on-click=phone-teams-mode]').length"),0,'no Agents switch, even with a saved preference');
  const list="document.querySelector('#mobile-session-list')";
  const team=list+".querySelector('.desktop-team-fold[data-team="+TEAM+"]').closest('.desktop-team-row')";
  await waitFor(list+".textContent.includes('Projects') && "+team+"?.innerText.includes('1 on a task')",'Teams and Projects',5000);
  await waitFor(team+".querySelector('.team-pins .row-pin-mark')?.getClientRects().length",'visible folded pin',5000);
  assert.equal(await ev(list+".innerText.match(/1 working/g)?.length"),1,'one working count for a working team without tasks');
  const row=team+".querySelector('.session-group-item[data-pinned]')";
  const checkPin=async()=>{
   const geometry=await ev(`(()=>{
    const card=${row}, mark=card.querySelector('.phone-pin-mark'), button=card.querySelector('.row-pin-action');
    if (!mark || !button) return null;
    const name=card.querySelector('.session-label').getBoundingClientRect(), icon=mark.getBoundingClientRect();
    const action=button.getBoundingClientRect(), box=card.getBoundingClientRect();
    return {gap:icon.left-name.right, visible:icon.width>0 && icon.height>0,
     decorative:mark.getAttribute('aria-hidden')==='true' && !mark.closest('button') && !mark.hasAttribute('data-on-click') && getComputedStyle(mark).pointerEvents==='none',
     separate:action.width>=44 && action.height>=44 && action.left>box.left+box.width/2 && action.left>=icon.right};
   })()`);
   assert.ok(geometry?.decorative && geometry.visible && geometry.gap>=0 && geometry.gap<=12 && geometry.separate,
    'noninteractive pin by the name, separate Unpin to the right of center: '+JSON.stringify(geometry));
  };
  await checkPin();
  await shot('phone-teams-home-folded');
  await ev(team+".querySelector('.desktop-team-fold').click();true");
  await waitFor(team+".textContent.includes('Check release build')",'task title',5000);
  for(const theme of ['dark','light']){
   await require("./helpers/contrast").setTheme(ev,theme);
   const layout=await ev(`(()=>{
    const group=${team}, title=group.querySelector('.desktop-team-toggle strong');
    const card=group.querySelector('.session-group-item').getBoundingClientRect();
    return {left:card.left,right:innerWidth-card.right,color:getComputedStyle(title).color,
     heading:parseFloat(getComputedStyle(${list}.querySelector('.desktop-teams-section')).paddingLeft),
     header:parseFloat(getComputedStyle(group.querySelector('.desktop-team-line')).paddingLeft)};
   })()`);
   assert.deepEqual(layout,{left:12,right:12,color:theme==='dark'?'rgb(250, 250, 250)':'rgb(31, 35, 40)',heading:16,header:14},
    theme+' phone matches the approved card insets, heading and header spacing, and team name colour');
   assert.equal(await ev(team+".querySelector('.session-group-item').dataset.sessionId"),TEAM+'0-id');
   assert.ok(await ev(team+".querySelector('.sleeping-summary-row .status-caret').offsetWidth > 0"),'sleeping fold has a visible chevron');
   assert.ok(await ev(team+".querySelector('.session-avatar').offsetWidth >= 44 && "+team+".innerText.includes('Checking the release notes.')"),'full agent card');
   assert.match(await ev(team+'.innerText'),/#812/);
   assert.equal(await ev(list+'.scrollWidth <= innerWidth'),true);
   const buttons=await ev("[..."+team+".querySelectorAll('.desktop-team-fold,.desktop-team-open-page,.sidebar-kebab-btn')].map(b=>[b.offsetWidth,b.offsetHeight])");
   assert.ok(buttons.length>=5&&buttons.every(([w,h])=>w>=44&&h>=44),JSON.stringify(buttons));
   await checkPin();
   await shot('phone-teams-home-'+theme);
  }
  await ev(row+".querySelector('.sidebar-kebab-btn').click();true");
  await waitFor(row+".querySelector('.sidebar-kebab-menu [data-on-click=agent-pin]')?.innerText.includes('Unpin')",'Unpin in agent menu',5000);
 }catch(e){console.error(await ev("document.querySelector('#mobile-session-list')?.innerText"));await shot('phone-teams-home-fail');throw e;}finally{await removeBoards(ev,[TEAM,'coral-windows-team']);await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
