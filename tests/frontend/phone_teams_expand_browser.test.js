// Task #27625: on a phone, each team row has its own expand button that shows the team's agents under the row; the rest of the row still opens the Orchestrator.
const assert = require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const BASE=require('./test_base').BASE;
const {removeBoards}=require('./helpers/board_cleanup');
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect({phoneView:'teams'});
 const shot=require('./helpers/browser_shot')(Page);
 const TEAM='coral-go-team';
 const team=`#mobile-session-list .desktop-team-row:has(.desktop-team-fold[data-team="${TEAM}"])`;
 const expand=`document.querySelector('#mobile-session-list .desktop-team-fold[data-team="${TEAM}"]')`;
 const inline=`[...document.querySelectorAll('${team} .desktop-team-agents .session-group-item')]`;
 try {
  await Page.enable();
  await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD+`\nlocalStorage.removeItem('coral-phone-agents-view');(()=>{const f=window.fetch;window.fetch=(u,o)=>String(u?.url||u).includes("/api/system/auth-status")?Promise.resolve(new Response(JSON.stringify({authenticated:true,password_set:true,strict_local_auth:true,local:true}),{status:200,headers:{"Content-Type":"application/json"}})):f(u,o);})();`});
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await Emulation.setTouchEmulationEnabled({enabled:true});
  await Page.navigate({url:BASE});await Page.loadEventFired();await install();
  await ev(`(()=>{for(const k of Object.keys(localStorage))if(/^coral-(phone-team-open|sleeping-expanded):/.test(k))localStorage.removeItem(k);const m=window.__m;for(const id of Object.keys(m.agents))delete m.agents[id];for(const team of ['${TEAM}','coral-windows-team'])for(const [i,name] of ['Orchestrator','Lead Dev','DevOps','Reviewer'].entries())m.add(team+i,name,3,{board_project:team,display_name:name,board_is_orchestrator:i===0,sleeping:i===3});m.add('solo','Solo Research',3,{display_name:'Solo Research',sleeping:false});T.state.liveSessions=Object.values(m.agents).map(a=>({...m.entry(a),summary:a.board_project?'Walk the phone UI.':'Compare phone navigation.',last_activity:new Date(Date.now()-60000).toISOString()}));T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
  await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row').length===2`,'two team rows',5000);
  await shot('phone-teams-expand-closed-390');
  // The expand button: its own 44 px target at the row's right edge, folded, named for the team.
  assert.ok(await ev(`!!${expand}`),'each team row has its own expand button');
  assert.match(await ev(`document.querySelector('${team} .desktop-team-toggle').getAttribute('aria-label')`),/^Open .+, (Idle|\d+ (needs you|working|asleep|on a task))/,'the row\'s name says its signal for a screen reader');
  const geo=await ev(`(()=>{const b=${expand},r=b.getBoundingClientRect(),row=b.closest('.desktop-team-row').querySelector('.desktop-team-toggle').getBoundingClientRect();return {w:r.width,h:r.height,right:r.right,rowRight:row.right,inner:innerWidth,nested:!!b.closest('.desktop-team-toggle')}})()`);
  assert.ok(geo.w>=44&&geo.h>=44,'expand target is at least 44 px: '+JSON.stringify(geo));
  assert.ok(geo.right<=geo.inner&&geo.rowRight<=geo.right-43,'the button sits at the row right edge: '+JSON.stringify(geo));
  assert.equal(geo.nested,false,'the button is not inside the row button');
  assert.equal(await ev(`${expand}.getAttribute('aria-expanded')`),'false');
  assert.equal(await ev(`${expand}.getAttribute('aria-label')`),'Expand '+TEAM);
  assert.equal(await ev(`${inline}.length`),0,'folded by default');
  assert.equal(await ev(`(()=>{const cs=getComputedStyle(document.querySelector('${team} .desktop-team-line'));return cs.userSelect||cs.webkitUserSelect})()`),'none','a long press does not select the row text');
  // Expand: the awake agents show inline, Orchestrator first, asleep ones behind the "N asleep" fold; focus stays on the button.
  await ev(`${expand}.focus();${expand}.click();true`);
  await waitFor(`${inline}.length===3`,'three awake agents inline',5000);
  assert.equal(await ev(`${expand}.getAttribute('aria-expanded')`),'true');
  assert.equal(await ev(`document.activeElement===${expand}`),true,'focus stays on the expand button');
  assert.deepEqual(await ev(`${inline}.map(b=>b.querySelector('.session-label-name').textContent)`),['Orchestrator','Lead Dev','DevOps']);
  assert.equal(await ev(`${expand}.getAttribute('aria-expanded')`),'true','open state is kept per team');
  assert.equal(await ev(`document.querySelectorAll('#mobile-session-list .desktop-team-agents').length`),1,'only that team opens');
  const fold=`document.querySelector('${team} .desktop-team-agents [data-on-click="group-sleeping-expand"]')`;
  assert.equal((await ev(`${fold}?.textContent`)).replace(/\s+/g,' ').trim(),'Sleeping 1');
  assert.equal(await ev(`${fold}.getAttribute('aria-expanded')`),'false');
  await ev(`${fold}.focus();${fold}.click();true`);
  await waitFor(`${inline}.length===4`,'asleep agent shows after the fold',5000);
  assert.equal(await ev(`${fold}.getAttribute('aria-expanded')`),'true');
  assert.equal(await ev(`document.activeElement===${fold}`),true,'focus stays on the asleep fold');
  await shot('phone-teams-expand-open-390');
  await ev(`${fold}.focus();${fold}.click();true`);
  await waitFor(`${inline}.length===3`,'asleep fold closes',5000);
  // The open state survives a redraw of the list.
  await ev(`import((window.__coralStatic||'/static/')+'mobile.js').then(m=>m.syncMobileAgentList()).then(()=>true)`);
  assert.equal(await ev(`${inline}.length`),3,'still open after a redraw');
  assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth`),'no sideways scroll');
  // An agent row opens that agent.
  await ev(`${inline}[1].click();true`);
  await waitFor(`T.state.currentSession?.display_name==='Lead Dev'`,'inline agent opens',5000);
  await ev(`document.querySelector('[data-on-click="mobile-back"]').click();true`);
  await waitFor(`!!${expand}&&${inline}.length===3`,'back on Teams, team still open',5000);
  // Collapse.
  await ev(`${expand}.focus();${expand}.click();true`);
  await waitFor(`${inline}.length===0`,'collapsed',5000);
  assert.equal(await ev(`${expand}.getAttribute('aria-expanded')`),'false');
  assert.equal(await ev(`document.activeElement===${expand}`),true,'focus stays on the button after collapse');
  assert.equal(await ev(`${expand}.getAttribute('aria-expanded')`),'false');
  // Task #27667: the name opens the agents too; only the icon opens the Team page.
  await ev(`document.querySelector('${team} .desktop-team-toggle').click();true`);
  await waitFor(`T.state.currentSession?.display_name==='Orchestrator'`,'the name opens the lead chat',5000);
  assert.equal(await ev(`!!document.querySelector('#team-page-view')?.getClientRects().length`),false,'the name does not open the Team page');
  await ev(`document.querySelector('[data-on-click="mobile-back"]').click();true`);
  await ev(`document.querySelector('${team} .desktop-team-open-page').click();true`);
  await waitFor(`!!document.querySelector('#team-page-view')?.getClientRects().length`,'the icon opens the Team page',5000);
  console.log('phone_teams_expand_browser: 44 px expand button, inline agents with asleep fold, focus, persistence, agent tap, name toggle and the Team page icon ok');
 }finally{await removeBoards(ev,[TEAM,'coral-windows-team']);await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
