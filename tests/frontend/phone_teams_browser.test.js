// #26217: a phone opens teams first, keeps solo agents, and offers every worker.
const assert = require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const BASE=require('./test_base').BASE;
const {removeBoards}=require('./helpers/board_cleanup');
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect({phoneView:'teams'});
 const shot=require('./helpers/browser_shot')(Page);
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:`localStorage.removeItem('coral-phone-agents-view');`});await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD+`\n(()=>{const f=window.fetch;window.fetch=(u,o)=>String(u?.url||u).includes("/api/system/auth-status")?Promise.resolve(new Response(JSON.stringify({authenticated:true,password_set:true,strict_local_auth:true,local:true}),{status:200,headers:{"Content-Type":"application/json"}})):f(u,o);})();`});
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await Emulation.setTouchEmulationEnabled({enabled:true});
  await Page.navigate({url:BASE});await Page.loadEventFired();await install();
  await ev(`(()=>{const f=window.fetch;window.fetch=(input,init)=>{const u=String(input?.url||input);if(u.includes('/api/team-artifacts?')&&u.includes('team=coral-go-team'))return Promise.resolve(new Response(JSON.stringify({total:1,artifacts:[{name:"phone-proposals.md"}]}),{status:200,headers:{'Content-Type':'application/json'}}));return f(input,init)};return true})()`);
  await ev(`(()=>{localStorage.removeItem('coral-phone-agents-view');const m=window.__m;for(const id of Object.keys(m.agents))delete m.agents[id];for(const team of ['coral-go-team','coral-windows-team'])for(const [i,name] of ['Orchestrator','Lead Dev','DevOps','Reviewer'].entries())m.add(team+i,name,3,{board_project:team,display_name:name,board_is_orchestrator:i===0,sleeping:false});m.add('solo','Solo Research',3,{display_name:'Solo Research',sleeping:false});m.add('shell','Demo Shell',0,{agent_type:'terminal',display_name:'Demo Shell',sleeping:false});T.state.liveSessions=Object.values(m.agents).map(a=>({...m.entry(a),permission_mode:"plan",working:/go-team[01]$/.test(a.name),summary:a.board_project?(a.board_project==='coral-go-team'?'Walk Coral phone UI to optimize buttons and propose a Teams view.':'Fix shadow terminals launching on Windows with Coral.'):a.agent_type==='terminal'?'dev build ready · demo-repo (main)':'Compare phone navigation patterns for agent teams.',last_activity:new Date(Date.now()-60000).toISOString()}));T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
  await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row').length===2`,'two team rows',5000);
  await waitFor(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.teamNeedsCount(T.state.liveSessions.find(s=>s.board_project==='coral-go-team').board_project).value===1)`,'the review file is counted for the team',5000);
  assert.equal(await ev(`document.querySelectorAll('.phone-team-needs-text, #mobile-session-list .desktop-team-row.needs-you').length`),0,'a file in review does not mark the team row (task #27118)');
  assert.equal(await ev(`document.querySelectorAll('#mobile-session-list .session-group-item:not(.desktop-team-row .session-group-item)').length`),2);
  assert.equal(await ev(`document.querySelectorAll('#mobile-session-list .desktop-team-row .phone-team-avatar, #mobile-session-list .session-group-item:not(.desktop-team-row .session-group-item) .phone-solo-avatar').length`),0,'the rows have a status dot, not an avatar tile (task #26888)');
  assert.equal(await ev(`document.querySelectorAll('#mobile-session-list .desktop-team-toggle strong').length`),2);
  for(const [width,height] of [[390,844],[360,780]]) {
   await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile:true});
   await ev(`import((window.__coralStatic||'/static/')+'mobile.js').then(m=>m.syncMobileAgentList()).then(()=>true)`);
   assert.ok(await ev(`(()=>{const rows=[...document.querySelectorAll('#mobile-session-list .desktop-team-row,#mobile-session-list .session-group-item:not(.desktop-team-row .session-group-item)')];return rows.length===4&&rows.at(-1).getBoundingClientRect().bottom<innerHeight-56&&document.documentElement.scrollWidth<=innerWidth})()`),'all teams and solo above fold at '+width);
   assert.equal(await ev(`document.querySelectorAll('.phone-teams-toggle button,[data-on-click="phone-teams-mode"]').length`),0,'no phone mode controls at '+width);
   assert.ok(await ev(`(() => { const b=document.querySelector('[data-phone-teams-new]'),r=b.getBoundingClientRect();return r.width>=44&&r.height>=44; })()`),'creation keeps a 44 px target at '+width);
   await shot('phone-teams-'+width);
  }
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await ev(`(() => { const r = document.querySelector('#mobile-session-list .desktop-team-fold'); if (r.getAttribute('aria-expanded') !== 'true') r.click(); return true; })()`);
  await waitFor(`!!document.querySelector('#mobile-session-list .desktop-team-agents .session-group-item')`,'the name opens the team\'s agents (task #27667)',4000);
  await ev(`document.querySelector('#mobile-session-list .desktop-team-agents .session-group-item').click();true`);
  await waitFor(`document.querySelector('[data-phone-team-roster]')?.textContent.includes('4')`,'team chat roster');
  await waitFor(`/phone-proposals\\.md/.test(document.getElementById('phone-team-needs')?.getAttribute('aria-label')||'')`,'the bar still names the file in review',5000);
  await shot('phone-team-chat-390');
  await ev(`document.querySelector('[data-phone-team-roster]').click();true`);
  await waitFor(`document.querySelectorAll('.phone-team-sheet .phone-team-sheet-agent').length===4`,'four agents in sheet');
  assert.ok(await ev(`document.querySelector('.phone-team-sheet').textContent.includes('Board')`));
  assert.ok(await ev(`(() => { const tile = document.querySelector('.phone-team-sheet [data-tab="needs"]'), cs = getComputedStyle(tile); return cs.borderTopColor === getComputedStyle(document.documentElement).getPropertyValue('--warning').trim() || cs.borderTopColor === getComputedStyle(document.querySelector('#phone-team-needs')).borderBottomColor; })()`), 'pending Needs tile has the amber border');
  await shot('phone-team-sheet-390');
  await ev(`document.querySelectorAll('.phone-team-sheet .phone-team-sheet-agent')[1].click();true`);
  await waitFor(`T.state.currentSession?.display_name==='Lead Dev'`,'worker opens from roster');
  assert.equal(await ev(`document.querySelectorAll('.phone-team-sheet[open]').length`),0);
  assert.equal(await ev(`document.querySelectorAll('#phone-team-chat-identity').length`),0,'worker retains individual identity');
  await ev(`document.querySelector('[data-on-click="mobile-back"]').click();true`);
  await ev(`(() => { const r = document.querySelector('#mobile-session-list .desktop-team-fold'); if (r.getAttribute('aria-expanded') !== 'true') r.click(); return true; })()`);
  await waitFor(`!!document.querySelector('#mobile-session-list .desktop-team-agents .session-group-item')`,'the name opens the team\'s agents (task #27667)',4000);
  await ev(`document.querySelector('#mobile-session-list .desktop-team-agents .session-group-item').click();true`);
  await waitFor(`!!document.querySelector('[data-phone-team-roster]')`,'Orchestrator roster returns');
  await ev(`document.querySelector('[data-phone-team-roster]').click();true`);
  await waitFor(`!!document.querySelector('.phone-team-sheet[open] .phone-team-full-page')`,'full Team page control');
  await ev(`document.querySelector('.phone-team-full-page').click();true`);
  await waitFor(`[...document.querySelectorAll('#team-page-view h1')].some(e=>e.getClientRects().length&&e.textContent.includes('coral-go-team'))`,'full Team page opens from Teams roster',10000);
  await ev(`window.switchNavTab('home');true`);
  await waitFor(`!!document.querySelector('#mobile-session-list.desktop-teams-list')?.getClientRects().length`,'Teams home restored');
  await ev(`localStorage.setItem('coral-phone-agents-view','agents'); import((window.__coralStatic||'/static/')+'mobile.js').then(m=>m.syncMobileAgentList()).then(()=>true)`);
  assert.equal(await ev(`document.getElementById('mobile-agent-list').dataset.phoneTeams`),'teams','old Agents preference cannot restore the switch');
  assert.equal(await ev(`document.querySelectorAll('.phone-teams-toggle button,[data-on-click="phone-teams-mode"]').length`),0);
  await shot('phone-agents-390');
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await Emulation.setTouchEmulationEnabled({enabled:false});
  await ev(`import((window.__coralStatic||'/static/')+'mobile.js').then(m=>m.syncMobileAgentList()).then(()=>true)`);
  assert.ok(await ev(`!!document.getElementById('live-sessions-list')&&!document.getElementById('mobile-agent-list').dataset.phoneTeams`),'desktop list restored');
  console.log('phone_teams_browser: 390/360 list, team chat, roster, Agents toggle and desktop ok');
 }finally{await removeBoards(ev,['coral-go-team','coral-windows-team']);await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
