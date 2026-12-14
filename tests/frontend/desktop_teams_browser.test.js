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
   await ev(`document.querySelector('.sidebar-header [data-display-button]').click();true`);
   await waitFor(`!!document.querySelector('#display-panel [data-desktop-view="teams"]')`,'View choice in Group and filter',4000);
   await waitFor(`!!document.querySelector('#display-panel [data-desktop-view="teams"]')?.getClientRects().length`,'View choice is visible');
   await shot('desktop-team-view-choice-'+width);
   await ev(`document.querySelector('#display-panel [data-desktop-view="teams"]').click();true`);
   await waitFor(`document.querySelectorAll('.desktop-team-row').length===1`,'one team row');
   assert.equal(await ev(`document.querySelectorAll('.desktop-solo-row').length`),1);
   await shot('desktop-teams-'+width);
   await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-open"]').click();true`);
   await waitFor(`document.querySelector('#desktop-team-identity')?.textContent.includes('desktop-team')`,'team named Orchestrator header');
   assert.equal(await ev(`document.querySelector('#command-input').placeholder`),'Message desktop-team…');
   assert.equal(await ev(`document.querySelector('[data-on-click=desktop-team-sleep]')?.textContent.trim()`),'Sleep','team header has Sleep');
   assert.equal(await ev(`document.querySelector('#chat-find-btn').getClientRects().length`),0,'Find is behind More');
   await ev(`document.querySelector('[data-on-click=desktop-team-more]').click();true`);
   await waitFor(`!!document.querySelector('#chat-find-btn').getClientRects().length`,'More retains Find control');
   assert.ok(await ev(`!!document.querySelector('#live-view-btn-terminal').getClientRects().length`),'More retains Terminal control');
   assert.equal(await ev(`document.querySelector('#live-view-switch-menu').getClientRects().length`),0,'phone-only switch stays hidden on desktop');
   await shot('desktop-team-more-'+width);
   await ev(`document.querySelector('[data-on-click=desktop-team-more]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
   assert.equal(await ev(`document.activeElement?.dataset.onClick`),'desktop-team-more','Escape returns focus to More');
   await ev(`document.querySelector('[data-on-click=desktop-team-sleep]').click();true`);
   await waitFor(`document.querySelector('#confirm-modal-title')?.textContent==='Sleep agent'&&!!document.querySelector('#confirm-modal').getClientRects().length`,'Sleep retains existing confirmation');
   await ev(`document.querySelector('#confirm-modal [data-on-click=m-hide-confirm-modal]').click();true`);
   await ev(`(async()=>{const original=window.fetch;window.fetch=(url,opts)=>String(url).includes('/api/team-artifacts?')?Promise.resolve(new Response(JSON.stringify({total:1,artifacts:[]}),{status:200,headers:{'Content-Type':'application/json'}})):original(url,opts);const m=await import((window.__coralStatic||'/static/')+'inbox_sidebar.js');await m.refreshTeamNeedsCount('desktop-team',true);return true})()`);
   await waitFor(`document.querySelector('#desktop-team-needs')?.textContent.includes('1 item waiting on you')`,'review count refresh updates team header');
   assert.ok(await ev(`document.querySelector('.desktop-team-row').textContent.includes('1 needs you')`),'team row shares the review count');
   await ev(`document.querySelector('[data-desktop-roster]').click();true`);
   await waitFor(`!!document.querySelector('.desktop-team-roster')`,'roster');
   assert.ok(await ev(`['On a task','No task','Team page'].every(t=>document.querySelector('.desktop-team-roster').textContent.includes(t))`));
   await shot('desktop-team-roster-'+width);
   await ev(`document.querySelector('.desktop-team-roster button').focus();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
   assert.equal(await ev(`document.activeElement?.hasAttribute('data-desktop-roster')`),true,'Escape returns focus to roster trigger');
   await ev(`document.querySelector('[data-desktop-roster]').click();true`);
   await ev(`document.querySelector('[data-desktop-roster]').click();document.querySelector('.desktop-team-fold').click();true`);
   await waitFor(`!!document.querySelector('.desktop-team-workers .desktop-worker-group')`,'folded team has task groups');
   await ev(`document.querySelector('.desktop-team-fold').focus();T.render.renderLiveSessions(T.state.liveSessions);true`);
   assert.equal(await ev(`document.activeElement?.className`),'desktop-team-fold','redraw retains focused fold');
   for(const entry of ['.desktop-team-header-actions [data-on-click=desktop-team-page]','.desktop-team-roster [data-on-click=desktop-team-page]','.desktop-team-workers [data-on-click=desktop-team-page]']){
    if(entry.includes('roster'))await ev(`document.querySelector('[data-desktop-roster]').click();true`);
    await ev(`document.querySelector(${JSON.stringify(entry)}).click();true`);
    await waitFor(`!!document.querySelector('#team-page-view')?.getClientRects().length&&T.state.selectedTeam==='desktop-team'`,'Team page entry '+entry);
    await ev(`document.querySelector('[data-on-click=desktop-team-open]').click();true`);
    await waitFor(`!!document.querySelector('#live-session-view')?.getClientRects().length`,'return to team chat');
   }
   await ev(`(async()=>{const f=await import((window.__coralStatic||'/static/')+'agent_filter.js');f.setAgentFilter('solo research');T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
   await waitFor(`document.querySelectorAll('.desktop-team-row').length===0&&document.querySelectorAll('.desktop-solo-row').length===1`,'Teams uses agent search');
   await ev(`(async()=>{const f=await import((window.__coralStatic||'/static/')+'agent_filter.js');f.setAgentFilter('');T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
   await waitFor(`document.querySelectorAll('.desktop-team-row').length===1`,'clearing search restores Teams');
   await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:false});
   await waitFor(`!document.body.classList.contains('desktop-team-chat')`,'phone clears desktop header');
   assert.equal(await ev(`getComputedStyle(document.querySelector('.desktop-team-choice')).display`),'none');
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
   await waitFor(`document.querySelectorAll('.desktop-team-row').length===1`,'desktop Teams preference survives phone resize');

  }
 }finally{await client.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
