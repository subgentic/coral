// #23299: a team has one Inbox home; its count and archived rows say what they mean.
// Real shared views, 1280/390 dark/light. Collect failures after screenshots so the
// unmodified base produces the same visual evidence as the fixed build.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const sceneShots = require('./helpers/scene_shots');
const BASE = require('./test_base').BASE;
const TEAM = `walk-three-${Date.now() % 100000}`;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const { coralReady, settle } = require('./helpers/wait').bind(ev);
 const shot = sceneShots(Page, 'team-walk-three'), failures = [];
 const check = (ok, message) => { if (!ok) failures.push(message); };
 const S = `(window.__coralStatic || '/static/')`;
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  await Emulation.setDeviceMetricsOverride({ width:1280,height:900,deviceScaleFactor:1,mobile:false });
  await Page.navigate({ url:BASE+'/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
  // #27886: the desktop sidebar's Teams list reads this team's count as soon as the team exists (and keeps it 30 s), so the counting stub goes in before the team is made
  await ev(`(() => { const real=window.fetch.bind(window); window.__walkReads=0; window.fetch=(u,o={})=>{const url=new URL(String(u),location.origin); const json=b=>Promise.resolve(new Response(JSON.stringify(b),{status:200,headers:{'content-type':'application/json'}}));
   if(url.pathname==='/api/team-artifacts' && url.searchParams.get('team')==='${TEAM}') { window.__walkReads++; return json({artifacts:[],total:2}); }
   if(url.pathname==='/api/board/${TEAM}/status') return json({agents:['Orchestrator','Backend Dev'].map(name=>({name,subscriber_id:name,availability:window.__walkArchived?'archived':'available',tasks:[]}))});
   if(url.pathname==='/api/board/${TEAM}/branches') return json({available:true,repos:[{base:'main',worktrees:[{branch:'main',head:'abc123',main:true,ahead:0,behind:0,changed:0,untracked:0}]}]});
   if(url.pathname==='/api/board/${TEAM}/tasks') return json({tasks:[{id:9,title:'Map the harbour',status:'in_progress',assigned_to:'Backend Dev',claimed_at:new Date().toISOString(),created_at:new Date().toISOString()}],total_open:1});
   return real(u,o); }; return true; })()`);
  await seed(ev, TEAM);
  await ev(`(async()=>{window.__walk={ rows:await import(${S}+'teams_list.js'), links:await import(${S}+'team_label_link.js'), nav:await import(${S}+'nav.js'), inbox:await import(${S}+'inbox_sidebar.js') };return true;})()`);
  // The first Teams list must obtain its count, without requiring a trip into the team.
  await ev(`(()=>{const box=document.createElement('div'); box.id='walk-list'; document.body.append(box);box.style.cssText='position:fixed;inset:110px 12px auto;z-index:15;background:var(--bg-primary);padding:12px'; const rows=[{key:'${TEAM}',board:'${TEAM}',name:'Harbor lights',actions:[],open(){},star(){}}]; const draw=()=>box.replaceChildren(__walk.rows.teamsNode(rows,{redraw:draw}));draw();return true;})()`);
  await settle(400);
  const first = await ev(`({reads:__walkReads,text:document.getElementById('walk-list').innerText})`);
  check(first.reads>0,'Teams list fetches its own Needs you count');
  // Explicit refresh lets the base expose the contradictory caught-up copy too.
  await ev(`__walk.inbox.refreshTeamNeedsCount('${TEAM}',true).then(()=>true)`);
  await waitFor(`document.getElementById('walk-list').textContent.includes('2 need you')`, 'Teams row has its count', 8000);
  check(!/all caught up/.test(await ev(`document.getElementById('walk-list').textContent`)),'a waiting team does not also say all caught up');
  for(const width of [1280,390])for(const theme of ['dark','light']){await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);await settle(150);await shot(`teams-${width}-${theme}`);}
  check(await ev(`(()=>{const a=[...document.querySelectorAll('#walk-list .ir-agent-dot')].map(a=>a.getBoundingClientRect());return a.length>1&&a.every((r,i)=>!i||r.left>=a[i-1].right);})()`),'avatar initials have separate circles');
  await ev(`document.getElementById('walk-list').remove();true`);
  const href = await ev(`__walk.links.teamLabelLink('${TEAM}',{name:'Harbor lights'}).querySelector('a').getAttribute('href')`);
  check(href.includes('/inbox/teams/'),'Inbox team links open the Inbox team home');
  await ev(`__walk.nav.go({view:'team',id:'${TEAM}',inbox:true,sub:'agents'});true`);
  await waitFor(`document.getElementById('team-panel-agents')?.getClientRects().length && document.querySelector('#team-panel-agents .ir-row')`, 'team Agents rows', 10000);
  await waitFor(`document.getElementById('team-page-health')?.dataset.n==='2'`, 'header uses the same two Needs you items', 8000);
  for (const width of [1280,390]) for (const theme of ['dark','light']) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
   await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`); await settle(200);
   const a=await ev(`(()=>{const h=document.getElementById('team-page-health'),w=h.querySelector('.team-health-words'),r=w.getBoundingClientRect();return {words:!!r.width&&!!r.height,overflow:document.documentElement.scrollWidth>innerWidth+1};})()`);
    check(width < 640 ? !a.words : a.words,`${width}/${theme}: header keeps the count's words`); check(!a.overflow,`${width}/${theme}: no page overflow`);
   await shot(`header-${width}-${theme}`);
  }
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  check(await ev(`(()=>{const c=document.querySelector('#team-tab-artifacts .team-tab-count'),next=document.getElementById('team-tab-knowledge');c.textContent='';c.setAttribute('data-pending','');const x=next.getBoundingClientRect().left;c.textContent='12';const y=next.getBoundingClientRect().left;c.textContent='';c.removeAttribute('data-pending');return Math.abs(x-y)<1;})()`),'a late count does not move its neighbouring tab');
  await settle(150);
  check(await ev(`(()=>{const strip=document.getElementById('team-tabs'),last=document.getElementById('team-tab-linked'),r=last.getBoundingClientRect(),s=strip.getBoundingClientRect();return r.right<=s.right+1&&strip.scrollWidth<=strip.clientWidth+1&&!strip.dataset.more;})()`),'1280: last tab fits without a scroll arrow');
  await ev(`(()=>{window.__walkArchived=true; T.state.liveSessions=T.state.liveSessions.map(a=>({...a,team_archived:true,working_directory:'/Users/example/Projects/harbor-lights'})); __LIVE=__LIVE.map(a=>({...a,team_archived:true})); __walk.nav.go({view:'team',id:'${TEAM}',inbox:true,sub:'goals'});return true;})()`);
  await ev(`__walk.nav.go({view:'team',id:'${TEAM}',inbox:true,sub:'agents'});true`);
  await waitFor(`document.querySelector('#team-panel-agents .filter-menu') /* the State menu, task #24554 */`, 'archived team Agents filter', 8000);
  await waitFor(`document.querySelector('#team-panel-agents .workers-cap')`, 'saved workers help loads', 8000);
  await settle(350);
  for (const width of [1280,390]) for (const theme of ['dark','light']) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
   await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`); await settle(150);
   const visible=await ev(`[...document.querySelectorAll('#team-panel-agents .ir-row')].filter(r=>r.getClientRects().length).map(r=>r.textContent).join(' ')`);
   check(/Backend Dev/.test(visible),`${width}/${theme}: archived team's All includes kept agents`);
   check(!/needs measuring/.test(await ev(`document.getElementById('team-panel-agents').textContent`)),'worker help contains no internal measurement note');
   await shot(`archived-agents-${width}-${theme}`);
  }
  await ev(`__walk.nav.go({view:'team',id:'${TEAM}',inbox:true,sub:'tasks'});true`);
  await waitFor(`document.querySelector('#team-panel-tasks .ir-row[data-task-id="9"]')`, 'archived team task', 8000);
  check(/archived/i.test(await ev(`document.querySelector('#team-panel-tasks .ir-row[data-task-id="9"] .ir-status').textContent`)),'in-progress task explains its team is archived');
  for(const width of [1280,390])for(const theme of ['dark','light']){await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);await settle(150);await shot(`archived-tasks-${width}-${theme}`);}
  await ev(`__walk.nav.go({view:'team',id:'${TEAM}',inbox:true,sub:'artifacts'});true`);
  await waitFor(`document.getElementById('team-panel-artifacts')?.getClientRects().length && /Files you add/.test(document.getElementById('team-panel-artifacts').textContent)`, 'artifacts empty help', 8000);
  check(!/\/Users\//.test(await ev(`document.getElementById('team-panel-artifacts').textContent`)),'empty Artifacts help does not print a home path');
  for(const width of [1280,390])for(const theme of ['dark','light']){await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);await settle(150);await shot(`artifacts-${width}-${theme}`);}
  await ev(`__walk.nav.go({view:'team',id:'${TEAM}',inbox:true,sub:'branches'});true`);
  await waitFor(`document.querySelector('.branches-count')`, 'one branch count', 8000);
  check((await ev(`document.querySelector('.branches-count').textContent`))==='1 worktree','singular worktree');
  for(const width of [1280,390])for(const theme of ['dark','light']){await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);await settle(150);await shot(`branches-${width}-${theme}`);}
  await ev(`__walk.nav.go({view:'team',id:'${TEAM}',inbox:true,sub:'messages'});true`);
  await waitFor(`document.querySelector('#mb-messages .mb-message') && document.querySelector('.mb-view-btn[data-view="chat"]')`, 'Board and view switch', 8000);
  await ev(`document.querySelector('.mb-view-btn[data-view="chat"]').click();true`);
  await waitFor(`document.querySelector('#mb-messages .mb-qr') && !document.getElementById('mb-messages').classList.contains('mb-table')`, 'Chat Reply', 8000);
  for(const width of [1280,390])for(const theme of ['dark','light']){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);await settle(150);
   if(width===390){const b=await ev(`(()=>{const b=document.querySelector('#mb-messages .mb-qr'),r=b.getBoundingClientRect(),p=getComputedStyle(b,'::after');return {h:r.height,target:r.height-parseFloat(p.top)-parseFloat(p.bottom)};})()`);check(b.h<=28&&b.target>=44,'phone Chat Reply is compact with a finger-sized target');}
   await ev(`(()=>{const b=document.getElementById('mb-messages');b.scrollTop=b.scrollHeight;return true;})()`);await settle(150);
   await shot(`chat-${width}-${theme}`);
  }
  assert.deepEqual(failures,[],failures.join('\n'));
  console.log('PASS team walk 3: consistent Inbox home/counts, visible count words, stable tabs and honest archived rows');
 } finally { await removeBoards(ev,[TEAM]).catch(()=>{}); await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
