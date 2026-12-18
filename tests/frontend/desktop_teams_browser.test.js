// #26271: opt-in desktop Teams, preserving the default Agents view and phone.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=require('./helpers/browser_shot')(Page);
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,1400]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();
   await ev(`(()=>{localStorage.removeItem('coral-desktop-agent-view');localStorage.removeItem('coral-show-summary');localStorage.removeItem('coral_display_panel_open');window.__m.agents={};for(const [i,name] of ['Orchestrator','Lead Developer','Reviewer'].entries())window.__m.add(name,name[0],3,{board_project:'desktop-team',display_name:name,board_is_orchestrator:i===0,sleeping:false});window.__m.add('Solo Research','S',3,{sleeping:false});T.state.liveSessions=Object.values(window.__m.agents).map(a=>({...window.__m.entry(a),summary:'Desktop Teams work',working:a.name==='Lead Developer',board_task:a.name==='Lead Developer'?{id:17,title:'Build desktop Teams'}:null}));T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
   await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item').length>=4`,'classic Agents are default');
   await waitFor(`!!document.querySelector('.desktop-team-choice [data-desktop-view="teams"]')`,'View choice over the list (task #27817: it was in Group and filter)',4000);
   await waitFor(`!!document.querySelector('.desktop-team-choice [data-desktop-view="teams"]')?.getClientRects().length`,'View choice is visible');
   await shot('desktop-team-view-choice-'+width);
   await ev(`document.querySelector('.desktop-team-choice [data-desktop-view="teams"]').click();true`);
   await waitFor(`document.querySelectorAll('.desktop-team-row').length===1`,'one team row');
   assert.equal(await ev(`document.querySelectorAll('#live-sessions-list > .session-group-item').length`),1);
   await shot('desktop-teams-'+width);
   await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]').click();true`); // the chevron opens the team's agents (task #27857: the name opens the Orchestrator and leaves the fold alone); an agent's row opens its chat
   await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item')`,'the chevron opens the team\'s agents');
   await ev(`[...document.querySelectorAll('.desktop-team-agents .session-group-item')].find(li=>/Orchestrator/.test(li.textContent)).click();true`);
   await waitFor(`!!document.querySelector('#terminal-header-identity')?.getClientRects().length&&document.querySelector('#terminal-header-identity').textContent.includes('Orchestrator')`,'the regular agent header names the Orchestrator');
   await waitFor(`!!document.querySelector('#chat-status-bar .chat-status-terminal')?.getClientRects().length`,'the lazy chat status bar mounts its Terminal switch (#26753)');
   const regularBar=`(()=>({identity:!!document.querySelector('#desktop-team-identity'),actions:!!document.querySelector('.desktop-team-header-actions'),chat:document.body.classList.contains('desktop-team-chat'),find:!!document.querySelector('#chat-find-btn')?.getClientRects().length,terminal:!!document.querySelector('#chat-status-bar .chat-status-terminal')?.getClientRects().length}))()`;
   assert.deepEqual(await ev(regularBar),{identity:false,actions:false,chat:false,find:true,terminal:true},'the Orchestrator opened from Desktop Teams has the regular header (#26437)');
   assert.equal(await ev(`document.querySelector('#command-input').placeholder.startsWith('Message desktop-team')`),true);
   await shot('desktop-team-regular-header-'+width);
   await ev(`(async()=>{const original=window.fetch;window.fetch=(url,opts)=>String(url).includes('/api/team-artifacts?')?Promise.resolve(new Response(JSON.stringify({total:1,artifacts:[]}),{status:200,headers:{'Content-Type':'application/json'}})):original(url,opts);const m=await import((window.__coralStatic||'/static/')+'inbox_sidebar.js');await m.refreshTeamNeedsCount('desktop-team',true);await m.refreshTeamNeedsCount('desktop-team',true);return true})()`); // the first call can hand back the sidebar's refresh already in flight to the real server (0); the second, forced, reads the stub (red under load, task #26436)
   await waitFor(`document.querySelector('#desktop-team-needs')?.textContent.includes('1 item waiting on you')`,'review count refresh updates the needs bar');
   assert.ok(await ev(`(()=>{const r=document.querySelector('.desktop-team-row');return !r.textContent.includes('needs you')&&!r.classList.contains('needs-you')&&!r.querySelector('.desktop-team-dot.needs')})()`),'a file in review does not mark the team row (task #27118)');
   await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item')`,'an open team lists the Agents view rows (task #26436)');
   await ev(`document.querySelector('.desktop-team-fold').focus();T.render.renderLiveSessions(T.state.liveSessions);true`);
   assert.equal(await ev(`document.activeElement?.className`),'desktop-team-fold','redraw retains focused fold');
   for(const entry of ['.desktop-team-row .desktop-team-open-page','.desktop-team-tools .sidebar-kebab-menu [data-on-click=desktop-team-page]']){ // the header's Open team page icon, and the team menu's first item (task #26605: the people icon is gone)
    if(entry.includes('kebab'))await ev(`document.querySelector('.desktop-team-tools .sidebar-kebab-btn').click();true`);
    await ev(`document.querySelector(${JSON.stringify(entry)}).click();true`);
    await waitFor(`!!document.querySelector('#team-page-view')?.getClientRects().length&&T.state.selectedTeam==='desktop-team'`,'Team page entry '+entry);
    await ev(`(()=>{const r=document.querySelector('.desktop-team-row');if(!r.querySelector('.desktop-team-agents'))r.querySelector('[data-on-click=desktop-team-fold]').click();return true})()`);
    await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item')`,'the roster is open');
    await ev(`[...document.querySelectorAll('.desktop-team-agents .session-group-item')].find(li=>/Orchestrator/.test(li.textContent)).click();true`);
    await waitFor(`!!document.querySelector('#live-session-view')?.getClientRects().length`,'return to team chat');
   }
   await ev(`(async()=>{const f=await import((window.__coralStatic||'/static/')+'agent_filter.js');f.setAgentFilter('solo research');T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
   await waitFor(`document.querySelectorAll('.desktop-team-row').length===0&&document.querySelectorAll('#live-sessions-list > .session-group-item').length===1`,'Teams uses agent search');
   await ev(`(async()=>{const f=await import((window.__coralStatic||'/static/')+'agent_filter.js');f.setAgentFilter('');T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
   await waitFor(`document.querySelectorAll('.desktop-team-row').length===1`,'clearing search restores Teams');
   await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:false});
   await waitFor(`!document.body.classList.contains('desktop-team-chat')`,'phone clears desktop header');
   await waitFor(`!!document.querySelector('#phone-team-chat-identity')?.getClientRects().length`,'the phone shows its own team header for the Orchestrator (phone Teams, #26217)',5000); // phone_teams.js loads lazily on a phone and swaps the identity for its team button: checking the regular identity at once raced it (red under load, task #26436)
   assert.deepEqual(await ev(`(()=>({identity:!!document.querySelector('#desktop-team-identity'),actions:!!document.querySelector('.desktop-team-header-actions'),chat:document.body.classList.contains('desktop-team-chat'),header:!!document.querySelector('#live-session-view .terminal-header')?.getClientRects().length}))()`),{identity:false,actions:false,chat:false,header:true},'the phone has no desktop team bar: the regular header with the phone Teams identity (390)');
   assert.equal(await ev(`getComputedStyle(document.querySelector('.desktop-team-choice')).display`),'none');
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
   await waitFor(`document.querySelectorAll('.desktop-team-row').length===1`,'desktop Teams preference survives phone resize');

  }
 }finally{await client.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
