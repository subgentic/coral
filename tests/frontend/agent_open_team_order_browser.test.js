// #27059: an individual agent is open (selectedTeam is empty), pointer outside.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {coralReady} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try {
  await Page.enable();
  await Page.addScriptToEvaluateOnNewDocument({source:require('./helpers/phone_agents_mode').SOURCE});
  await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:800,deviceScaleFactor:1,mobile:width===390});
   await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(async()=>{
    const {state}=await import((window.__coralStatic||'/static/')+'state.js');
    const mobile=await import((window.__coralStatic||'/static/')+'mobile.js');
    for(const k of ['coral-teams-show-all','coral_collapsed_groups'])localStorage.removeItem(k);
    localStorage.setItem('coral-group-team','true');window.switchNavTab('agents');
    state.settings.group_order='[]';state.selectedTeam='';state.atWelcome=false;
    const teams=['alpha','beta','gamma','delta'];
    window.__orderDraw=n=>{
     const order=n%2?['delta','gamma','beta','alpha']:teams;
     window._coralSetLiveSessions(teams.map(t=>({session_id:t+'-1',name:t+'-1',agent_type:'claude',working_directory:'/tmp/'+t,board_project:t,sleeping:false,last_message:{role:'agent',text:'post '+n,at:new Date(Date.now()-order.indexOf(t)*3600000).toISOString()}})));
     mobile.syncMobileAgentList();
    };
    window.__orderDraw(0);
    // Navigation keeps an abbreviated currentSession; resolve its board from the live feed.
    state.currentSession={type:'live',session_id:'beta-1',name:'beta-1'};
    window.__orderDraw(0);
    return true;
   })()`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
   await client.Input.dispatchMouseEvent({type:'mouseMoved',x:width-2,y:790});
   const list=width===390?'#mobile-session-list':'#live-sessions-list';
   // Desktop is always Teams (#27886); phone Agents keeps its grouped list.
   const names=width===390?`[...document.querySelectorAll('${list} li.session-team-group > .session-group-header')].map(x=>x.dataset.groupName)`:`[...document.querySelectorAll('${list} .desktop-team-row [data-on-click="desktop-team-open"]')].map(x=>x.dataset.team)`;
   await waitFor(`(${names}).includes('beta')`,width+' beta drawn',10000);
   await ev(`(()=>{const names=()=>${names};window.__orderResult={at:names().indexOf('beta'),flips:0,posts:0,done:false};const start=performance.now();const timer=setInterval(()=>{const r=window.__orderResult;window.__orderDraw(++r.posts);if(names().indexOf('beta')!==r.at)r.flips++;if(performance.now()-start>=60000){clearInterval(timer);r.done=true}},2000);return true})()`);
   await waitFor(`window.__orderResult.flips>0||window.__orderResult.done`,width+' sixty seconds of posts',75000);
   const result=await ev('window.__orderResult');
   assert.equal(result.flips,0,width+' open agent team keeps its slot: '+JSON.stringify(result));
   assert.ok(result.posts>=30,width+' exercised a full minute of posts');
  }
  console.log('PASS open agent team holds its slot for 60 s of posts at 1280 and 390');
 } finally {await client.close()}
})().catch(e=>{console.error(e);process.exit(1)});
