// #26136: hover actions never change any folder/computer/agent row geometry.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs, coralReady } = require('./helpers/wait');
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=require('./helpers/browser_shot')(Page), failures=[];
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:process.env.CORAL_TEST_URL+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(()=>{localStorage.setItem('coral-group-team','true');localStorage.setItem('coral-group-task','false');localStorage.setItem('coral-group-computer','true');T.state.hub=true;T.state.servers=[{id:'local',label:'This computer',status:'online'},{id:'box-b',label:'Other computer',status:'online'}];const rows=['ended','sleep','live'].map((id,i)=>({session_id:id,name:'no_more_jira',display_name:'Agent '+(i+1),agent_type:i===0?'codex':'claude',working_directory:'/work/no_more_jira',repo_name:'no_more_jira',sleeping:i<2,sleep_reason:i===0?'agent_exited':null,working:i===2,board_unread:i===2?2:0,skipped_send:i===2?{why:'a prompt is open',what:'nudge'}:null}));T.state.liveSessions=rows;T.render.renderLiveSessions(rows);return true})()`);
   await require('./helpers/expand_desktop_teams')(ev, { sleeping: true });
   if(width===390)await ev(`import((window.__coralStatic||'/static/')+'mobile.js').then(m=>m.syncMobileAgentList()).then(()=>true)`);
   const list=width===1280?'#live-sessions-list':'#mobile-session-list';
   await waitFor(`document.querySelectorAll('${list} .session-group-item').length===3`,'three fixture rows',8000);
   await ev(`(()=>{const list=document.querySelector('${list}'),team=document.createElement('li'),agents=document.createElement('ul');team.className='session-team-group';agents.className='board-card-agents';team.append(agents);Array.from(list.querySelectorAll('.session-group-item')).forEach(row=>{const copy=row.cloneNode(true);copy.dataset.sessionId+='-team';agents.append(copy);});list.append(team);return true;})()`);
   await ev(`document.querySelectorAll('${list} .session-group-item').forEach(row=>{const pin=document.createElementNS('http://www.w3.org/2000/svg','svg');pin.setAttribute('class','row-pin-mark');pin.setAttribute('width','10');pin.setAttribute('height','10');row.querySelector('.session-name-row').append(pin);let time=row.querySelector('.session-time');if(!time){time=document.createElement('span');time.className='session-time';row.querySelector('.session-name-row').append(time);}time.textContent='17m';});true`);
   for(const theme of ['dark','light']) {
    await ev(`import((window.__coralStatic||'/static/')+'settings_core.js').then(m=>m.applyTheme('${theme}')).then(()=>true)`);
    await client.Input.dispatchMouseEvent({type:'mouseMoved',x:width-5,y:5});await ev(framesJs(3));
    const geometry=()=>ev(`Array.from(document.querySelectorAll('${list} .server-group-header,${list} .session-group-header,${list} .session-group-item')).filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return [e.dataset.sessionId||e.textContent.trim().slice(0,40),r.top,r.height,...Array.from(e.querySelectorAll('.session-label,.status-queued,.chip,.row-pin-mark')).map(n=>{const b=n.getBoundingClientRect();return [n.className,b.x,b.y,b.width,b.height]})]})`);
    const before=await geometry();assert.ok(before.length>=3,'visible row geometry');
    if(width===1280)assert.ok(await ev(`!!document.querySelector('${list} .folder-copy-btn') && !!document.querySelector('${list} .server-group-header')`),'folder and computer fixture headings');
    const targets=await ev(`Array.from(document.querySelectorAll('${list} .server-group-header,${list} .session-group-header,${list} .session-group-item,${list} .folder-copy-btn,${list} .group-kebab')).map((e,i)=>{e.dataset.hoverProbe=i;return i})`);
    for(const i of targets) {
     const r=await ev(`(()=>{const e=document.querySelector('[data-hover-probe="${i}"]');const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height}})()`);
     if(!r.w||!r.h)continue;
     await client.Input.dispatchMouseEvent({type:'mouseMoved',x:r.x,y:r.y});await ev(framesJs(3));
     if(await ev(`document.querySelector('[data-hover-probe="${i}"]')?.dataset.sessionId==='sleep'`))await shot(`sidebar-hover-sleeping-${width}-${theme}`);
     if(width===1280)assert.ok(await ev(`Array.from(document.querySelectorAll('${list} .session-group-item')).every(row=>{const p=row.querySelector('.row-pin-mark').getBoundingClientRect(),k=row.querySelector('.sidebar-kebab-btn').getBoundingClientRect();const w=row.querySelector('.session-name-row > [data-mode="wake"]'),b=w?.getBoundingClientRect();return (p.right<=k.left||p.bottom<=k.top||k.bottom<=p.top)&&(!b||!b.width||!b.height||p.right<=b.left||b.right<=p.left||p.bottom<=b.top||b.bottom<=p.top);})`),'pin and More never overlap');
     const after=await geometry();if(JSON.stringify(after)!==JSON.stringify(before))failures.push({width,theme,target:i,before,after});
    }
    await client.Input.dispatchMouseEvent({type:'mouseMoved',x:width-5,y:5});
    const stable = await ev(`(()=>{const rows=Array.from(document.querySelectorAll('${list} .session-group-item')).filter(r=>r.getClientRects().length);const boxes=r=>JSON.stringify(Array.from(r.querySelectorAll('.session-label,.status-queued,.chip,.row-pin-mark')).map(n=>{const b=n.getBoundingClientRect();return [b.x,b.y,b.width,b.height]}));return rows.every(row=>{const wasActive=row.classList.contains('active'),before=boxes(row),pin=row.querySelector('.row-pin-mark');row.classList.add('active');row.querySelector('.sidebar-kebab-btn')?.focus({preventScroll:true});const focused=boxes(row);document.activeElement?.blur();row.classList.toggle('active',wasActive);const nameBox=()=>JSON.stringify(Array.from(row.querySelectorAll('.session-label,.status-queued,.chip')).map(n=>{const b=n.getBoundingClientRect();return [b.x,b.y,b.width,b.height]}));const pinned=nameBox();pin.remove();const unpinned=nameBox();row.querySelector('.session-name-row').append(pin);return before===focused&&pinned===unpinned&&before===boxes(row);});})()`);
    assert.ok(stable,'focus, selected and pin removal preserve geometry');
    await shot(`sidebar-hover-${width}-${theme}`);
   }
  }
 }finally{await client.close();}
 assert.deepEqual(failures,[],'hover must not move or resize any row');console.log('sidebar_hover_geometry_browser: ok');
})().catch(e=>{console.error(e);process.exit(1)});
