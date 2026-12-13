// #24474: first-team chat matches mock v6 and keeps suggestions across reloads.
// The isolated runner's mock-agent is the only CLI launched.
// On Windows a copy of the mock-agent (temp/claude.exe) reads claude.exe.env, which sets MOCK_AGENT_FIRST_TURN/READY/TRANSCRIPT/QUIET=1 and MOCK_AGENT_REPLIES, then runs the mock-agent.
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs}=require('./helpers/wait');
const {quietLaunchNotice,restoreLaunchNotice}=require('./helpers/launch_notice');
const {removeBoards,removeTeams}=require('./helpers/board_cleanup');
const {BASE}=require('./test_base');
(async()=>{
 const {client,Page,Emulation,ev,waitFor}=await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

 const {Input}=client;
 const guard=await require('./helpers/settings_guard').guardSettings();
 const failures=[], check=(ok,label,data)=>{console.log(`[${ok?'PASS':'FAIL'}] ${label}${data?' '+JSON.stringify(data):''}`);if(!ok)failures.push(label);};
 let temp,session,original,other;
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 try{
  await Page.enable();await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await quietLaunchNotice(Page,ev,BASE+'/');await coralReady(ev);
  original=await ev(`fetch('/api/settings').then(r=>r.json()).then(d=>(d.settings||d).cli_path_claude)`);
  if(!/^mock-agent(?:\.exe)?$/.test(path.basename(original||'')))throw Error('Only the runner mock-agent may launch');
  temp=fs.mkdtempSync(path.join(os.tmpdir(),'first-chat-'));
  const reply="Hi, I'm the Orchestrator of your team.\n\nHow to work with us:\n- Tell me what you want. I split it into tasks for the team.\n- Decisions and finished work wait for you in Needs you.\n- See progress under Goals in the Inbox.\n\nI put the Getting started guide in Needs you, under the goal Getting started tutorial.\n\nWhat do you want to work on first?";
  fs.writeFileSync(path.join(temp,'replies.json'),JSON.stringify([{text:reply}]));
  const q=s=>"'"+s.replace(/'/g,"'\\''")+"'", cli=path.join(temp,process.platform==='win32'?'claude.exe':'claude');
  if(process.platform==='win32'){fs.copyFileSync(original,cli);fs.writeFileSync(cli+'.env',['FIRST_TURN','READY','TRANSCRIPT','QUIET'].map(k=>'MOCK_AGENT_'+k+'=1').join('\n')+'\nMOCK_AGENT_REPLIES='+path.join(temp,'replies.json')+'\n');} // Coral starts the CLI itself on Windows, so no wrapper can set its environment: a copy of the mock-agent reads it from claude.exe.env beside it
  else fs.writeFileSync(cli,'#!/bin/sh\nMOCK_AGENT_FIRST_TURN=1 MOCK_AGENT_READY=1 MOCK_AGENT_TRANSCRIPT=1 MOCK_AGENT_QUIET=1 MOCK_AGENT_REPLIES='+q(path.join(temp,'replies.json'))+' exec '+q(original)+' "$@"\n',{mode:0o755});
  await ev(`fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({cli_path_claude:${JSON.stringify(cli)},inbox_first_team:'on'})}).then(r=>r.ok)`);
  await ev(`window.__holdFirstReply=true;window.__firstReplyFetch=window.fetch;window.fetch=async(...args)=>{const r=await window.__firstReplyFetch(...args);if(window.__holdFirstReply && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(String(args[0])) && r.ok){const d=await r.json();return new Response(JSON.stringify({...d,messages:[],total:0,start:0,has_more:false}),{headers:{'Content-Type':'application/json'}});}return r;};true`);
  await ev(`document.querySelectorAll('dialog[open]').forEach(d=>d.close()); (async()=>{const root=window.__coralStatic||'/static/';window.toggleAgenticPanel(true);localStorage.removeItem('coral-agentic-collapsed');await(await import(root+'first_team.js')).launch('claude');})()`);
  await waitFor(`/Your Orchestrator is getting ready…/.test(document.querySelector('#live-history-messages .chat-empty-title')?.textContent||'')`,'first-team preparation while the mock reply is held',10000);
  session=await ev(`import((window.__coralStatic||'/static/')+'state.js').then(m=>({...m.state.currentSession}))`);
  await waitFor(`document.querySelectorAll('#first-team-ideas button').length===3`,'initial first-team suggestions before viewport changes',8000);
  await ev(framesJs(4));
  check(await ev(`document.getElementById('agentic-state').classList.contains('collapsed') && new Set([...document.querySelectorAll('#first-team-ideas button')].map(b=>Math.round(b.getBoundingClientRect().top))).size===1`),'initial 1280 launch closes Files and keeps three suggestions in one row');
  for(const width of [1280,390])for(const theme of ['dark','light']){
   await Emulation.setDeviceMetricsOverride({width,height:width===1280?800:844,deviceScaleFactor:1,mobile:width===390});
   await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);await ev(framesJs(4));
   check(await ev(`!document.querySelector('#live-history-messages .assistant') && document.querySelector('#live-history-messages .chat-empty-title')?.textContent==='Your Orchestrator is getting ready…' && !/Say hello to your agent|Type below to start/.test(document.querySelector('#live-history-messages .chat-empty')?.textContent||'')`),`${width} ${theme} held first reply shows preparation, not an invitation to start`);
   await waitFor(`!!document.querySelector('.first-team-terminal[href$="?view=terminal"]')`,'preparing terminal link');
   const link=await ev(`(()=>{const a=document.querySelector('.first-team-terminal');a.focus();return {text:a.textContent,focused:document.activeElement===a,href:a.getAttribute('href'),saved:localStorage.getItem('coral-live-view-mode')};})()`);
   check(link.focused&&link.text==='See terminal…'&&link.href.includes(session.session_id),`${width} ${theme} terminal link is keyboard reachable and names this session`,link);
   check(await ev(`(async()=>{const a=document.querySelector('.first-team-terminal');(await import((window.__coralStatic||'/static/')+'chat_prompt_empty.js')).syncEmptyState(document.getElementById('live-history-messages'));await ${framesJs(2)};return a.isConnected&&document.activeElement===a&&document.querySelectorAll('.first-team-terminal').length===1;})()`),`${width} ${theme} empty-state refresh preserves the focused link`);
   await shot(`first-chat-preparing-${width}-${theme}`);
   await Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await waitFor(`!document.getElementById('capture-wrapper').classList.contains('chat-mode') && !!document.querySelector('#capture-wrapper .xterm')?.getClientRects().length`,'terminal opens from the preparing link');
   await shot(`first-chat-terminal-${width}-${theme}`);
   check(await ev(`import((window.__coralStatic||'/static/')+'state.js').then(m=>m.state.currentSession.session_id===${JSON.stringify(session.session_id)} && localStorage.getItem('coral-live-view-mode')===${JSON.stringify(link.saved)})`),`${width} ${theme} opens this agent without changing the saved view`);
   await ev(`window.showChatView();true`);
   await waitFor(`document.getElementById('capture-wrapper').classList.contains('chat-mode') && !!document.querySelector('.first-team-terminal')`,'return to held first chat');
  }
  await waitFor(`(async()=>{const root=window.__coralStatic||'/static/',{state}=await import(root+'state.js'),{chatParams}=await import(root+'live_history_fetch.js'),s=state.currentSession;const r=await window.__firstReplyFetch('/api/sessions/live/'+encodeURIComponent(s.name)+'/chat?'+chatParams(s));const d=await r.json();return d.messages?.some(m=>m.type==='assistant');})()`,'mock reply available before releasing its held response',10000);
  await ev(`window.__holdFirstReply=false;import((window.__coralStatic||'/static/')+'live_history.js').then(m=>{m.resetLiveHistory({resume:true,forSession:${JSON.stringify(session?.session_id)}});return m.refreshLiveHistory();})`);
  await waitFor(`!!document.querySelector('#live-history-messages .assistant') && /Orchestrator of your team/.test(document.querySelector('#live-history-messages').textContent)`,'mock Orchestrator greeting',40000);
  check(await ev(`!document.querySelector('#live-history-messages .chat-empty, .first-team-terminal')`),'preparation and terminal link disappear when the first assistant reply arrives');
  const route=await ev('location.href');
  check(await ev(`localStorage.getItem('coral-agentic-collapsed')===null`),'first-chat close preserves the absent (default-open) dock preference');
  for(const width of [1280,390])for(const theme of ['dark','light']){
   await Emulation.setDeviceMetricsOverride({width,height:width===1280?800:844,deviceScaleFactor:1,mobile:width===390});
   if(width!==1280||theme!=='dark'){
    await Page.navigate({url:route});await Page.loadEventFired();await coralReady(ev);
    await waitFor(`/Orchestrator of your team/.test(document.querySelector('#live-history-messages')?.textContent||'')`,'greeting after reload',30000);
   }
   await waitFor(`document.querySelectorAll('#first-team-ideas button').length===3`,'suggestions restored',8000).catch(()=>{});
   await ev(`document.querySelectorAll('dialog[open]').forEach(d=>d.close());document.documentElement.setAttribute('data-theme','${theme}');true`);await ev(framesJs(4));
   if(width<640) await require('./helpers/agent_phone_menu')(ev,waitFor).open();
   const m=await ev(`(()=>{const h=document.querySelector('#live-session-view .terminal-header'),chat=document.getElementById('live-history-messages'),row=document.getElementById('first-team-ideas'),b=[...(row?.querySelectorAll('button')||[])],visible=e=>!!e.getClientRects().length;return {header:h.innerText,folds:[...chat.querySelectorAll('.chat-starting,.chat-team-instructions')].filter(visible).length,dashes:[...chat.querySelectorAll('.chat-note')].filter(e=>visible(e)&&getComputedStyle(e,'::before').content.includes('—')).map(e=>e.className),ideas:b.map(x=>x.textContent),tops:b.map(x=>Math.round(x.getBoundingClientRect().top)),dock:document.getElementById('agentic-state').className,children:[...chat.children].slice(0,5).map(e=>[e.className,e.textContent.slice(0,90)])};})()`);
   const tag=`${width} ${theme}`;
   check(!m.folds&&!m.dashes.length,tag+' greeting is first, without internal notes',m);
   check(/Orchestrator/.test(m.header)&&/demo-team/.test(m.header)&&(width < 640 || /Claude Code/.test(m.header)),tag+' provider in chat header');
   if(width<640) await ev(`document.getElementById('phone-agent-more-btn').click(); true`);
   check(m.ideas.length===3,tag+' three suggestions survive navigation/reload');
   if(width===1280&&theme==='dark')check(!m.dock.includes('collapsed'),tag+' desktop after phone viewport restores the saved default-open Files preference');
   if(width===1280&&theme==='light')check(!m.dock.includes('collapsed'),'reopened first chat follows the saved default-open Files preference');
   await shot(`first-chat-${width}-${theme}`);
   if(width===1280&&theme==='dark'){
  await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  other=await ev(`fetch('/api/sessions/launch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agent_type:'claude',working_dir:${JSON.stringify(temp)},display_name:'Other mock chat'})}).then(r=>r.json())`);
  if(!other.session_id)throw Error('second isolated mock agent did not launch');
  await ev(`(async()=>{await(await import((window.__coralStatic||'/static/')+'api.js')).loadLiveSessions();await window.selectLiveSession(${JSON.stringify(other.session_name)},'claude',${JSON.stringify(other.session_id)});})()`);
  await waitFor(`document.querySelector('#live-session-view .terminal-header')?.textContent.includes('Other mock chat')`,'other mock chat selected',15000);
  await ev(framesJs(4));
  check(await ev(`!document.getElementById('agentic-state').classList.contains('collapsed')`),'another chat uses the default-open Files preference at 1280');
  await Page.navigate({url:route});await Page.loadEventFired();await coralReady(ev);
  await waitFor(`/Orchestrator of your team/.test(document.querySelector('#live-history-messages')?.textContent||'')`,'first chat restored after another agent',30000);
   }
  }
  const ordinary=await ev(`(async()=>{const root=window.__coralStatic||'/static/',{state}=await import(root+'state.js'),old=state.currentSession;try{state.currentSession={...old,session_id:'ordinary-chat'};const host=document.createElement('div');(await import(root+'chat_messages.js')).renderMessage({type:'user',content:'You were automatically joined to message board "ordinary".'},host);const empty=document.createElement('div');state.currentSession={...state.currentSession,starting:false,working:false,staleness_seconds:0};(await import(root+'chat_prompt_empty.js')).syncEmptyState(empty);return !!host.querySelector('.chat-starting') && empty.querySelector('.chat-empty-title')?.textContent==='Say hello to your agent';}finally{state.currentSession=old;}})()`);
  check(ordinary,'ordinary chats retain their starting-instructions note and generic empty state');
  if(await ev(`!!document.querySelector('#first-team-ideas button')`)){
   await ev(`document.querySelector('#first-team-ideas button').click();true`);
   await waitFor(`!document.getElementById('first-team-ideas')`,'suggestions used');
   await Page.navigate({url:route});await Page.loadEventFired();await coralReady(ev);
   await waitFor(`/Orchestrator of your team/.test(document.querySelector('#live-history-messages')?.textContent||'')`,'answered chat restored',30000);
   await ev(framesJs(4));check(await ev(`!document.getElementById('first-team-ideas')`),'used suggestions stay gone on reload');
   const codex=await ev(`(async()=>{const root=window.__coralStatic||'/static/',{state}=await import(root+'state.js'),old=state.currentSession.agent_type;try{state.currentSession.agent_type='codex';await(await import(root+'first_team_ideas.js')).resumeFirstChat();return /demo-team.*Codex/.test(document.getElementById('terminal-header-team').textContent);}finally{state.currentSession.agent_type=old;await(await import(root+'first_team_ideas.js')).resumeFirstChat();}})()`);
   check(codex,'Codex session type names Codex in the header (no Codex CLI launched)');

  }
 }finally{
  await ev(`if(window.__firstReplyFetch)window.fetch=window.__firstReplyFetch;true`).catch(()=>{});
  if(other?.session_id)await ev(`fetch('/api/sessions/live/'+encodeURIComponent(${JSON.stringify(other.session_name)})+'/kill',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session_id:${JSON.stringify(other.session_id)},agent_type:'claude'})})`).catch(()=>{});
  if(session)await ev(`fetch('/api/sessions/live/'+encodeURIComponent(${JSON.stringify(session.name)})+'/kill',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session_id:${JSON.stringify(session.session_id)},agent_type:'claude'})})`).catch(()=>{});
  if(session?.board_project){await removeBoards(ev,[session.board_project]).catch(()=>{});await removeTeams(ev,[session.board_project]).catch(()=>{});}
  await restoreLaunchNotice(ev);await guard.restore();if(temp)fs.rmSync(temp,{recursive:true,force:true});await client.close();
 }
 if(failures.length)throw Error(failures.join('\n'));
})().catch(e=>{console.error(e);process.exit(1);});
