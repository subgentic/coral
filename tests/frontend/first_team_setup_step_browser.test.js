// Task #24499 (Codex beta walk #24156): the first team chat starts with the Orchestrator's greeting, as mock v6 does. A setup command the Orchestrator runs before
// that greeting is not shown above it as a "1 step" line, for Claude and Codex alike; a step after the greeting, and steps in any other chat, still show.
// The isolated runner's mock-agent is the only CLI launched (as Claude Code, then as Codex with MOCK_AGENT_CODEX=1).
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs}=require('./helpers/wait');
const {quietLaunchNotice,restoreLaunchNotice}=require('./helpers/launch_notice');
const {removeBoards,removeTeams}=require('./helpers/board_cleanup');
const {BASE}=require('./test_base');
const GREETING="Hi, I'm the Orchestrator of your team.\n\nHow to work with us:\n- Tell me what you want. I split it into tasks for the team.\n- Decisions and finished work wait for you in Needs you.\n- See progress under Goals in the Inbox.\n\nI put the Getting started guide in Needs you, under the goal Getting started tutorial.\n\nWhat do you want to work on first?";
(async()=>{
 const {client,Page,Emulation,ev,waitFor}=await connect();
 const guard=await require('./helpers/settings_guard').guardSettings();
 const failures=[], check=(ok,label,data)=>{console.log(`[${ok?'PASS':'FAIL'}] ${label}${data?' '+JSON.stringify(data):''}`);if(!ok)failures.push(label);};
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 const q=s=>"'"+s.replace(/'/g,"'\\''")+"'";
 let temp, session=null, originals={};
 const stop=async()=>{
  if(!session)return;
  await ev(`fetch('/api/sessions/live/'+encodeURIComponent(${JSON.stringify(session.name)})+'/kill',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session_id:${JSON.stringify(session.session_id)},agent_type:${JSON.stringify(session.agent_type)}})})`).catch(()=>{});
  if(session.board_project){await removeBoards(ev,[session.board_project]).catch(()=>{});await removeTeams(ev,[session.board_project]).catch(()=>{});}
  session=null;
 };
 // What is on the page above the greeting, and whether it shows.
 const above=()=>ev(`(()=>{const chat=document.getElementById('live-history-messages'),kids=[...chat.children],g=kids.findIndex(e=>e.matches('.chat-bubble.assistant')),shown=e=>!!e.getClientRects().length;
   return {greeting:g,before:kids.slice(0,Math.max(g,0)).filter(e=>e.matches('.work-group,.work-rollup')).map(e=>({shown:shown(e),text:e.querySelector('.work-group-count')?.textContent||''})),first:kids.filter(shown).slice(0,2).map(e=>e.className)};})()`);
 try{
  await Page.enable();await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await quietLaunchNotice(Page,ev,BASE+'/');await coralReady(ev);
  originals=await ev(`fetch('/api/settings').then(r=>r.json()).then(d=>d.settings||d).then(s=>({claude:s.cli_path_claude,codex:s.cli_path_codex}))`);
  for(const p of ['claude','codex'])if(!/^mock-agent(?:\.exe)?$/.test(path.basename(originals[p]||'')))throw Error('Only the runner mock-agent may launch ('+p+')');
  if(process.platform==='win32'){console.log('[SKIP] the stand-in wrappers are shell scripts; this suite runs on the Mac and Linux');return;}
  temp=fs.mkdtempSync(path.join(os.tmpdir(),'first-step-'));
  // The greeting turn runs one setup command first (the Codex walk saw coral-board read), then greets.
  fs.writeFileSync(path.join(temp,'replies.json'),JSON.stringify([{text:GREETING,tool:{name:'Bash',command:'coral-board read',output:'No new messages.'}}]));
  for(const provider of ['claude','codex']){
   const env={MOCK_AGENT_FIRST_TURN:'1',MOCK_AGENT_READY:'1',MOCK_AGENT_TRANSCRIPT:'1',MOCK_AGENT_QUIET:'1',MOCK_AGENT_REPLIES:path.join(temp,'replies.json')};
   if(provider==='codex'){env.MOCK_AGENT_CODEX='1';if(process.env.CODEX_HOME)env.CODEX_HOME=process.env.CODEX_HOME;}
   const dir=path.join(temp,provider);fs.mkdirSync(dir);const cli=path.join(dir,provider);
   fs.writeFileSync(cli,'#!/bin/sh\n'+Object.entries(env).map(([k,v])=>k+'='+q(v)).join(' ')+' exec '+q(originals[provider])+' "$@"\n',{mode:0o755});
   await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
   await ev(`fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({cli_path_${provider}:${JSON.stringify(cli)},inbox_first_team:'on'})}).then(r=>r.ok)`);
   await ev(`document.querySelectorAll('dialog[open]').forEach(d=>d.close()); (async()=>{await(await import((window.__coralStatic||'/static/')+'first_team.js')).launch(${JSON.stringify(provider)});})()`);
   await waitFor(`/Orchestrator of your team/.test(document.querySelector('#live-history-messages .chat-bubble.assistant')?.textContent||'')`,provider+' mock Orchestrator greeting',40000);
   session=await ev(`import((window.__coralStatic||'/static/')+'state.js').then(m=>({...m.state.currentSession}))`);
   const route=await ev('location.href');
   for(const width of [1280,390]){
    await Emulation.setDeviceMetricsOverride({width,height:width===1280?800:844,deviceScaleFactor:1,mobile:width===390});
    await Page.navigate({url:route});await Page.loadEventFired();await coralReady(ev);
    await waitFor(`/Orchestrator of your team/.test(document.querySelector('#live-history-messages .chat-bubble.assistant')?.textContent||'')`,'greeting after reload',30000);
    await ev(`document.querySelectorAll('dialog[open]').forEach(d=>d.close());document.documentElement.setAttribute('data-theme','dark');true`);await ev(framesJs(4));
    const m=await above(), tag=`${provider} ${width}`;
    check(m.greeting>=0&&m.before.length>0,tag+' the setup step is in the transcript before the greeting (the case under test)',m);
    check(m.before.every(b=>!b.shown),tag+' no step line shows above the greeting',m);
    check(/assistant/.test(m.first[0]||''),tag+' the greeting is the first thing in the chat',m);
    await shot(`first-team-setup-step-${provider}-${width}-dark`);
   }
   // The same transcript in a chat that is not the first team chat keeps its step line.
   const ordinary=await ev(`(async()=>{const root=window.__coralStatic||'/static/',{state}=await import(root+'state.js'),old=state.currentSession,chat=document.getElementById('live-history-messages');try{state.currentSession={...old,session_id:'ordinary-chat'};
     (await import(root+'chat_messages.js')).renderMessage({type:'user',content:'hello'},document.createElement('div'));const g=chat.querySelector(':scope > .work-group');return !!g&&!!g.getClientRects().length;}finally{state.currentSession=old;(await import(root+'chat_messages.js')).renderMessage({type:'user',content:'hello'},document.createElement('div'));}})()`);
   check(ordinary,provider+' another chat with the same steps shows its step line');
   await stop();
  }
 }finally{
  await stop().catch(()=>{});
  await restoreLaunchNotice(ev);await guard.restore();if(temp)fs.rmSync(temp,{recursive:true,force:true});await client.close();
 }
 if(failures.length)throw Error(failures.join('\n'));
})().catch(e=>{console.error(e);process.exit(1);});
