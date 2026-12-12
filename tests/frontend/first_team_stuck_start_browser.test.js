// Task #25092 (Beta Tester phone walk of v2.1.31, M1): an Orchestrator whose CLI never gets ready showed "Your Orchestrator is getting ready…" with
// "Starting Claude… 488 s" counting and nothing that said what to check. After 90 s of a counted start the first-team chat says what to check
// (the same words as any agent's chat) and offers Restart beside See terminal; before 90 s it says neither.
// The isolated runner's mock-agent is the configured CLI; this suite points the Claude CLI at a stand-in script that starts and never emits
// anything (no live Claude). The 90 s are not waited out: the page's clock is moved 2 minutes ahead once the start is seen counting.
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs}=require('./helpers/wait');
const {quietLaunchNotice,restoreLaunchNotice}=require('./helpers/launch_notice');
const {removeBoards,removeTeams}=require('./helpers/board_cleanup');
const {BASE}=require('./test_base');
(async()=>{
 const {client,Page,Emulation,ev,waitFor}=await connect();
 const guard=await require('./helpers/settings_guard').guardSettings();
 const failures=[], check=(ok,label,data)=>{console.log(`[${ok?'PASS':'FAIL'}] ${label}${data?' '+JSON.stringify(data):''}`);if(!ok)failures.push(label);};
 let temp,session;
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 const liveName=()=>ev(`import((window.__coralStatic||'/static/')+'state.js').then(({state})=>{const r=(state.liveSessions||[]).find(x=>x.session_id===${JSON.stringify('SID')});return (r||state.currentSession).name||'';})`.replace('SID',session.session_id)); // the row's name now: it can change after the launch
 const card=()=>ev(`(()=>{const e=document.querySelector('#live-history-messages > .chat-empty');if(!e)return null;const r=e.querySelector('.first-team-restart');return {title:e.querySelector('.chat-empty-title')?.textContent||'',hint:e.querySelector('.chat-empty-hint')?.textContent||'',terminal:!!e.querySelector('.first-team-terminal'),restart:r&&!r.hidden&&r.getClientRects().length>0?{text:r.textContent,action:r.dataset.onClick,sid:r.dataset.sessionId,type:r.dataset.agentType,name:r.dataset.name}:null};})()`);
 try{
  await Page.enable();await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await quietLaunchNotice(Page,ev,BASE+'/');await coralReady(ev);
  const original=await ev(`fetch('/api/settings').then(r=>r.json()).then(d=>(d.settings||d).cli_path_claude)`);
  if(!/^mock-agent(?:\.exe)?$/.test(path.basename(original||'')))throw Error('Only the runner mock-agent may be configured');
  if(process.platform==='win32'){console.log('SKIP a never-ready stand-in CLI is a shell script (POSIX only)');return;}
  temp=fs.mkdtempSync(path.join(os.tmpdir(),'stuck-start-'));
  const cli=path.join(temp,'claude');
  fs.writeFileSync(cli,'#!/bin/sh\necho "stand-in CLI: never ready"\nexec sleep 3600\n',{mode:0o755}); // starts, never emits a first event
  await ev(`fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({cli_path_claude:${JSON.stringify(cli)},inbox_first_team:'on'})}).then(r=>r.ok)`);
  await ev(`document.querySelectorAll('dialog[open]').forEach(d=>d.close()); (async()=>{const root=window.__coralStatic||'/static/';window.toggleAgenticPanel(true);localStorage.removeItem('coral-agentic-collapsed');await(await import(root+'first_team.js')).launch('claude');})()`);
  await waitFor(`/Your Orchestrator is getting ready…/.test(document.querySelector('#live-history-messages .chat-empty-title')?.textContent||'')`,'first-team preparation',15000);
  session=await ev(`import((window.__coralStatic||'/static/')+'state.js').then(m=>({...m.state.currentSession}))`);
  await waitFor(`(()=>{const r=(window.T?.state?.liveSessions||[]).find(s=>s.session_id===${JSON.stringify(session.session_id)});return r?r.starting===true:!!document.getElementById('composer-starting-count');})()`,'the start is counted (row.starting)',15000).catch(()=>{});
  let c=await card();
  check(!!c&&c.title==='Your Orchestrator is getting ready…'&&!/Still not ready/.test(c.hint)&&!c.restart,'in the first seconds: getting ready, no check-what help and no Restart yet',c);
  await ev(`(()=>{const real=Date.now;Date.now=()=>real.call(Date)+120000;return true;})()`); // the start is now 2 minutes old for this page
  await waitFor(`/Still not ready after 90 s/.test(document.querySelector('#live-history-messages > .chat-empty .chat-empty-hint')?.textContent||'')`,'the check-what help after 90 s',8000).catch(()=>{});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:width===1280?800:844,deviceScaleFactor:1,mobile:width===390});await ev(framesJs(4));
   c=await card();
   const live=await liveName();
   check(!!c&&c.title==='Your Orchestrator is getting ready…','still says getting ready at '+width,c);
   check(!!c&&/Still not ready after 90 s\. Check that Claude is installed and signed in, then open the terminal to see what it says/.test(c.hint),`after 90 s it says what to check at ${width}`,c);
   check(!!c&&c.terminal,`See terminal stays at ${width}`,c);
   check(!!c?.restart&&c.restart.text==='Restart'&&c.restart.action==='agent-restart-same'&&c.restart.sid===session.session_id&&c.restart.type==='claude'&&c.restart.name===live,`a Restart for this agent is offered at ${width}`,c);
   await shot(`first-team-stuck-${width}`);
  }
  // Restart is only asked for, never sent: the page's call is recorded and answered with a stand-in 200. A real restart relaunches the team's agent in the background, which on a slower machine finishes after the cleanup below and brings the board back (#25264).
  const clicked=await liveName();
  await ev(`(()=>{window.__restartCalls=[];const f=window.fetch;window.__stuckFetch=f;window.fetch=(...a)=>{if(String(a[0]).includes('/restart')){window.__restartCalls.push(String(a[0]));return Promise.resolve(new Response('{"ok":true}',{status:200,headers:{'Content-Type':'application/json'}}));}return f(...a);};document.querySelector('.first-team-restart').click();return true;})()`);
  await waitFor(`window.__restartCalls.length>0`,'Restart asks the server to restart this agent',8000).catch(()=>{});
  const calls=await ev(`window.__restartCalls`);
  // The call's path names the session (its session_name, e.g. claude-<uuid>); liveName() is the row's name, which can be the team's display name ("demo-team") by then: they are two names for the one agent (task #26097).
  const named=await ev(`import((window.__coralStatic||'/static/')+'state.js').then(({state})=>({cur:state.currentSession&&state.currentSession.name,sid:state.currentSession&&state.currentSession.session_id}))`);
  check(named.sid===session.session_id&&calls.length>0&&calls.every(u=>u.includes('/api/sessions/live/'+encodeURIComponent(named.cur)+'/restart')),'Restart asks the server to restart this agent',{calls,clicked,named});
 }finally{
  await ev(`if(window.__stuckFetch)window.fetch=window.__stuckFetch;true`).catch(()=>{});
  // Everything this suite started is stopped and its board removed (#25258). Clicking Restart starts a NEW agent for the same team, so killing the two sessions the page knew is not enough: the agents on the team's board are
  // listed from the server, each stopped, until none is left, and only then is the board removed (a stopped agent still writes to its board while it shuts down, which brought a removed board back with 1 message and 1 subscriber).
  const liveRows=()=>ev(`fetch('/api/sessions/live').then(r=>r.json()).then(l=>(Array.isArray(l)?l:l.sessions||[]).filter(s=>s.status!=='inactive').map(s=>({name:s.name,session_id:s.session_id,agent_type:s.agent_type,board:s.board||s.board_project||''})))`).catch(()=>[]);
  const now=await ev(`import((window.__coralStatic||'/static/')+'state.js').then(m=>({...m.state.currentSession}))`).catch(()=>null);
  const known=[session,now].filter(x=>x?.session_id);
  const boards=new Set([session?.board_project,now?.board_project].filter(Boolean));
  for(const r of await liveRows())if(known.some(k=>k.session_id===r.session_id)&&r.board)boards.add(r.board);
  const mine=r=>known.some(k=>k.session_id===r.session_id)||(r.board&&boards.has(r.board));
  const killMine=async()=>{for(const r of (await liveRows()).filter(mine))await ev(`fetch('/api/sessions/live/'+encodeURIComponent(${JSON.stringify(r.name)})+'/kill',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session_id:${JSON.stringify(r.session_id)},agent_type:${JSON.stringify(r.agent_type||'claude')}})})`).catch(()=>{});};
  for(const until=Date.now()+10000;;){await killMine();if(!(await liveRows()).some(mine)||Date.now()>until)break;await new Promise(r=>setTimeout(r,100));} // sleep-ok: poll for the stopped agents to leave the live list
  if(boards.size){await removeBoards(ev,[...boards]).catch(()=>{});await removeTeams(ev,[...boards]).catch(()=>{});}
  await restoreLaunchNotice(ev);await guard.restore();if(temp)fs.rmSync(temp,{recursive:true,force:true});await client.close();
 }
 if(failures.length)throw Error(failures.join('\n'));
 console.log('PASS a first-team start stuck past 90 s says what to check and offers Restart');
})().catch(e=>{console.error(e);process.exit(1);});
