// Task #24510 (beta walk #24473, QA #24508): a Codex Orchestrator launched from Launch your first team can stand on a startup dialog of its CLI (here Codex's folder trust) before its first turn. Coral never answers
// it by itself. The first team chat does not say "Say hello to your agent" meanwhile: its card is headed with the dialog's name in plain words ("Codex asks: trust this folder?"), shows the dialog's whole text,
// keeps the person's own answers and Open terminal, and the three suggestions wait until it is answered. The agent's row names the dialog the same way.
// No live Codex: a shell stand-in named codex draws Codex 0.172's "Trust this folder?" (the words of ptymanager's codex_trust_folder_23459_test.go), wrapped and indented as Codex draws it, and waits. Mac and Linux.
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs}=require('./helpers/wait');
const {quietLaunchNotice,restoreLaunchNotice}=require('./helpers/launch_notice');
const {removeBoards,removeTeams}=require('./helpers/board_cleanup');
const {BASE}=require('./test_base');
const DIALOG="  Trust this folder? Codex can read, edit, and run files here, subject to your\n  permission settings. Folder settings can run code automatically, even without\n  a model request. Continue only if you trust this folder.\n\n› 1. Trust and continue\n  2. Back to Agent Command Center\n\n  Press enter to continue\n";
(async()=>{
 const {client,Page,Emulation,ev,waitFor}=await connect();
 const guard=await require('./helpers/settings_guard').guardSettings();
 const failures=[], check=(ok,label,data)=>{console.log(`[${ok?'PASS':'FAIL'}] ${label}${data?' '+JSON.stringify(data):''}`);if(!ok)failures.push(label);};
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 let temp, session=null, original;
 try{
  await Page.enable();await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await quietLaunchNotice(Page,ev,BASE+'/');await coralReady(ev);
  original=await ev(`fetch('/api/settings').then(r=>r.json()).then(d=>(d.settings||d).cli_path_codex)`);
  if(!/^mock-agent(?:\.exe)?$/.test(path.basename(original||'')))throw Error('Only the runner mock-agent (or this suite\'s shell stand-in) may launch');
  if(process.platform==='win32'){console.log('[SKIP] the stand-in is a shell script; this suite runs on the Mac and Linux');return;}
  temp=fs.mkdtempSync(path.join(os.tmpdir(),'first-dialog-'));
  const cli=path.join(temp,'codex'), dialog=path.join(temp,'dialog.txt');
  fs.writeFileSync(dialog,DIALOG);
  // Draws the dialog and waits for a key it never acts on (the person's answer is theirs; this suite never sends one).
  fs.writeFileSync(cli,'#!/bin/sh\ncase "$1" in --version|-V) echo "codex-cli 0.172.0"; exit 0;; esac\ncat '+JSON.stringify(dialog)+'\nexec sleep 3600\n',{mode:0o755});
  await ev(`fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({cli_path_codex:${JSON.stringify(cli)},inbox_first_team:'on'})}).then(r=>r.ok)`);
  await ev(`document.querySelectorAll('dialog[open]').forEach(d=>d.close()); (async()=>{await(await import((window.__coralStatic||'/static/')+'first_team.js')).launch('codex');})()`);
  await waitFor(`import((window.__coralStatic||'/static/')+'state.js').then(m=>m.state.currentSession?.agent_type==='codex')`,'the Codex Orchestrator chat opens',40000);
  session=await ev(`import((window.__coralStatic||'/static/')+'state.js').then(m=>({...m.state.currentSession}))`);
  const route=await ev('location.href');
  // The server reads the dialog off the screen: the live row says the agent waits on a startup dialog.
  await waitFor(`fetch('/api/sessions/live').then(r=>r.json()).then(l=>(Array.isArray(l)?l:l.sessions||[]).some(s=>s.session_id===${JSON.stringify(session.session_id)}&&s.waiting_for_input&&s.waiting_kind==='startup'))`,'the live row reports the startup dialog',45000)
   .catch(async()=>check(false,'the live row never reported the startup dialog',await ev(`fetch('/api/sessions/live').then(r=>r.json()).then(l=>(Array.isArray(l)?l:l.sessions||[]).filter(s=>s.session_id===${JSON.stringify(session.session_id)}).map(s=>({w:s.waiting_for_input,k:s.waiting_kind,r:s.waiting_reason,sum:s.waiting_summary,st:s.starting})))`)));
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:width===1280?800:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:route});await Page.loadEventFired();await coralReady(ev);
   await ev(`document.querySelectorAll('dialog[open]').forEach(d=>d.close());document.documentElement.setAttribute('data-theme','dark');true`);
   await waitFor(`!!document.querySelector('#live-history-messages > .chat-needs-input, #live-history-messages > .chat-empty')`,'the chat says something',20000).catch(()=>{});
   await waitFor(`!!document.querySelector('#live-history-messages > .chat-needs-input')`,'the waiting card',20000).catch(()=>{});
   if(width===1280){ // the desktop sidebar is the Teams list (task #27886): the team is folded until opened, so open it to see the agent's row
    await ev(`(()=>{const r=document.querySelector('#live-sessions-list .desktop-team-row:not(.is-open)');if(r)r.querySelector('[data-on-click="desktop-team-fold"]')?.click();return true;})()`);
    await waitFor(`!!document.querySelector('#live-sessions-list .session-group-item[data-session-id="'+${JSON.stringify(session.session_id)}+'"]')`,'the agent row in the open team',10000).catch(()=>{});
   }
   await ev(framesJs(4));
   const m=await ev(`(()=>{const chat=document.getElementById('live-history-messages'),shown=e=>!!e&&!!e.getClientRects().length,card=chat.querySelector(':scope > .chat-needs-input'),empty=chat.querySelector(':scope > .chat-empty');
     const open=[...(card?.querySelectorAll('button,a')||[])].filter(shown).map(b=>b.textContent.trim()).filter(t=>/terminal/i.test(t));
     const row=document.querySelector('#live-sessions-list .session-group-item[data-session-id="'+${JSON.stringify(session.session_id)}+'"]');
     return {text:chat.innerText.replace(/\\s+/g,' ').slice(0,500),hello:/Say hello/.test(chat.innerText),card:shown(card),heading:card?.querySelector('.cni-question')?.textContent||'',body:(card?.querySelector('.cni-target')?.textContent||'').replace(/\\s+/g,' '),open,answers:[...(card?.querySelectorAll('[data-n]')||[])].filter(shown).map(b=>b.textContent.replace(/\\s+/g,' ').trim()),ideas:shown(chat.querySelector(':scope > .first-team-ideas')),row:row?row.innerText.replace(/\\s+/g,' '):'(no row)',empty:shown(empty)?empty.innerText:''};})()`);
   const tag=`codex ${width}`;
   check(!m.hello,tag+' the chat does not say Say hello while the dialog holds the agent',m);
   check(m.card&&m.heading==='Codex asks: trust this folder?',tag+' the card names the dialog in plain words',m);
   check(m.body.includes('Trust this folder? Codex can read, edit, and run files here')&&m.body.endsWith('Continue only if you trust this folder.'),tag+' the card shows the dialog\'s whole text',m);
   check(m.open.length>0,tag+' it offers a way to open the terminal to answer it',m);
   check(m.answers.length===2&&/Trust and continue/.test(m.answers[0]),tag+' the person\'s own answers stay on the card',m);
   check(!m.ideas,tag+' the suggestions wait while the dialog holds the agent',m);
   if(width===1280)check(/Codex asks: trust this folder\?/.test(m.row),tag+' the agent\'s row names the dialog the same way',m);
   await shot(`first-team-startup-dialog-codex-${width}-dark`);
  }
  // Nothing was typed into the dialog: the stand-in is still drawing it.
  const still=await ev(`fetch('/api/sessions/live').then(r=>r.json()).then(l=>(Array.isArray(l)?l:l.sessions||[]).some(s=>s.session_id===${JSON.stringify(session.session_id)}&&s.waiting_kind==='startup'))`);
  check(still,'the dialog is still open: Coral answered nothing');
 }finally{
  if(session){
   await ev(`fetch('/api/sessions/live/'+encodeURIComponent(${JSON.stringify(session.name)})+'/kill',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session_id:${JSON.stringify(session.session_id)},agent_type:'codex'})})`).catch(()=>{});
   if(session.board_project){await removeBoards(ev,[session.board_project]).catch(()=>{});await removeTeams(ev,[session.board_project]).catch(()=>{});}
  }
  await restoreLaunchNotice(ev);await guard.restore();if(temp)fs.rmSync(temp,{recursive:true,force:true});await client.close();
 }
 if(failures.length)throw Error(failures.join('\n'));
})().catch(e=>{console.error(e);process.exit(1);});
