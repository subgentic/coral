// #26573: Escape closes the preview and retains its Artifacts tab and row.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {launchStandIn} = require('./helpers/stand_in_agent');
const {guardSettings} = require('./helpers/settings_guard');
const {removeBoards} = require('./helpers/board_cleanup');
const {coralReady, framesJs} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const guard=await guardSettings(), B='preview-escape-'+Date.now().toString(36);let author;
 const request=async(method,p,body)=>{const r=await fetch(BASE+p,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,data:await r.json().catch(()=>({}))};};
 const person=(method,p,body)=>ev(`fetch(${JSON.stringify(p)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body===undefined?'undefined':JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json().catch(()=>({}))}))`);
 const upload=async(name,text)=>{const r=await fetch(BASE+`/api/agent/artifacts?session_id=${author.sid}${name.endsWith("-reading.md")?"&tag=for+review&question=Read+this%3F":""}`,{method:'POST',headers:{'X-Coral-Session-Token':author.token,'Content-Type':'application/octet-stream','X-Artifact-Name':name,'X-Artifact-Media-Type':'text/markdown'},body:Buffer.from(text)});const d=await r.json();assert.equal(r.status,201,JSON.stringify(d));return String(d.digest||d.hex||d.id).replace(/^sha256:/,'');};
 try{
  assert.ok(process.env.CORAL_TEST_DATA_DIR,'isolated runner only');
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
  await request('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Preview Writer',job_title:'Writer'});
  author=await launchStandIn((m,p,b)=>request(m,p,p==='/api/sessions/launch'?{...b,board_id:B}:b),{displayName:'Preview Writer'});
  const reply=await(await fetch(BASE+'/api/sessions/live')).json(),live=(Array.isArray(reply)?reply:reply.sessions||[]).find(s=>s.session_id===author.sid);assert.ok(live);
  await request('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Preview Writer',job_title:'Writer',session_name:`${live.agent_type}-${author.sid}`});
  const hex=await upload(B+'-reading.md','# Reading '+B+'\n\n'+Array.from({length:180},(_,i)=>`Paragraph ${i}: Keep this document open while the team works.\n\n`).join(''));
  const Input=client.Input;
  const escape=async()=>{await Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await Input.dispatchKeyEvent({type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await ev(framesJs(3));};
  await ev(`import((window.__coralStatic||'/static/')+'kbd_areas.js')`);
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
   await ev(`(async()=>{const {state}=await import((window.__coralStatic||'/static/')+'state.js');state.currentSession={type:'live',name:${JSON.stringify(author.name)},session_id:'${author.sid}',board_project:'${B}',working_directory:'/tmp'};const {showView}=await import((window.__coralStatic||'/static/')+'utils.js');showView('live-session-view');document.getElementById('agentic-state').classList.remove('collapsed');const f=await import((window.__coralStatic||'/static/')+'changed_files.js');f.initFileSearch();f.syncFilesViewerSession();document.getElementById('agentic-tab-artifacts').click();})()`);
   await waitFor(`!!document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary')`,'agent artifact row',10000);
   if(width===1280){
    await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'preview_pane.js');m.openArtifactTab('coral://artifacts/${hex}',{server:'local',filename:'cancelled-loading.md'});m.closeAllTabs();const {importOnce}=await import((window.__coralStatic||'/static/')+'import_once.js');await importOnce('./artifact_toolbar.js');})()`);
    await ev(framesJs(3));
    assert.ok(await ev(`!document.getElementById('preview-pane').getClientRects().length`),'closing during toolbar loading never resurrects the preview');
   }
   await ev(`(()=>{const row=document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary');row.focus();row.click();})()`);
   await waitFor(`document.getElementById('preview-body')?.textContent.includes('Paragraph 179')`,'agent preview',10000);
   await ev(`window.showConfirmModal('Keep reading','A dialog above the preview',()=>{})`);
   await waitFor(`document.getElementById('confirm-modal')?.getClientRects().length>0`,'dialog above preview',10000);
   await escape();
   assert.ok(await ev(`!document.getElementById('confirm-modal').getClientRects().length&&document.getElementById('preview-pane').getClientRects().length>0`),'Escape closes dialog alone');
   await escape();
   if(width===390){
    assert.ok(await ev(`!document.getElementById('preview-pane').classList.contains('preview-phone-full')&&document.getElementById('preview-pane').getClientRects().length>0`),'first phone Escape leaves full screen and keeps the artifact');
    assert.ok(await ev(`document.activeElement===document.getElementById('preview-max-btn')`),'phone Escape focuses the full-screen toggle');
    await escape();
   }
   assert.ok(await ev(`document.getElementById('agentic-tab-artifacts').classList.contains('active')`),'Escape keeps Artifacts active at '+width);
   assert.ok(await ev(`!document.getElementById('preview-pane').getClientRects().length`),'Escape closes preview at '+width);
   assert.ok(await ev(`document.activeElement===document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary')`),'Escape returns focus to the artifact row at '+width);
   if(width===1280){
    await ev(`(()=>{const b=document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary');b.focus();b.click();})()`);
    await waitFor(`document.getElementById('preview-body')?.textContent.includes('Paragraph 179')`,'preview before maximize',10000);
    await ev(`document.getElementById('preview-dock-btn').click();document.getElementById('preview-max-btn').click()`);
    await waitFor(`document.querySelector('.live-body').classList.contains('preview-maximised')`,'maximized artifact preview',10000);
    await escape();
    assert.ok(await ev(`!document.querySelector('.live-body').classList.contains('preview-maximised')&&document.getElementById('preview-pane').getClientRects().length>0`),'first desktop Escape restores the preview beside Chat');
    assert.ok(await ev(`document.activeElement===document.getElementById('preview-max-btn')`),'desktop Escape focuses the maximise toggle');
    await escape();
    assert.ok(await ev(`!document.getElementById('preview-pane').getClientRects().length&&document.getElementById('agentic-tab-artifacts').classList.contains('active')`),'maximized artifact closes without switching tabs');
    assert.ok(await ev(`document.activeElement===document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary')`),'maximized preview returns to file row');
   }
   if(width===1280){
    await ev(`(()=>{const row=document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary');row.focus();row.click();})()`);
    await waitFor(`document.getElementById('preview-body')?.textContent.includes('Paragraph 179')`,'row-focused preview',10000);
    await ev(`document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary').focus()`);
    await escape();
    assert.ok(await ev(`!document.getElementById('preview-pane').getClientRects().length&&document.activeElement===document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary')`),'preview precedes keyboard-area fallback from the row');
   }
   for(const area of ['team','inbox']){
    if(area==='team') await ev(`window.openTeamPage('${B}',{tab:'artifacts'})`);
    else {
     await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'state.js').then(({state})=>state.inboxShowing).then(()=>import((window.__coralStatic||'/static/')+'inbox_tab.js')).then(m=>m.selectInboxTab('artifacts'))`);
     await ev(`import((window.__coralStatic||'/static/')+'inbox_artifacts.js').then(m=>m.setArtifactSearch('${B}'))`);
    }
    const root=area==='team'?'#team-page-view':'.inbox-artifacts-list',pane=area==='team'?'#detail-pane':'.inbox-detail-pane';
    await waitFor(`document.querySelector('${root} [data-artifact-id="${hex}"]')?.getClientRects().length>0`,area+' row',10000);
    await ev(`(()=>{const row=document.querySelector('${root} [data-artifact-id="${hex}"]');window.__escapeOpener=row.matches('button,a')?row:(row.querySelector('.ir-name,.dt-primary')||row);window.__escapeOpener.focus();window.__escapeOpener.click();})()`);
    await waitFor(`document.querySelector('${pane} .detail-doc')?.textContent.includes('Paragraph 179')`,area+' preview',10000);
    await ev(`(()=>{const b=document.querySelector('${pane} .artifact-detail-share');b.focus();b.click();})()`);
    await waitFor(`document.querySelector('${pane} [role="menu"][aria-label="Share"]')?.getClientRects().length>0`,area+' Share menu',10000);
    await escape();
    assert.ok(await ev(`!document.querySelector('${pane}').hidden&&!document.querySelector('${pane} [role="menu"][aria-label="Share"]')?.getClientRects().length`),area+' Escape closes menu alone');
    await escape();
    assert.ok(await ev(`document.querySelector('${pane}').hidden`),area+' Escape closes pane at '+width);
    if(area==='inbox') assert.ok(await ev(`document.getElementById('nav-tab-hub-inbox').classList.contains('active')`),'Escape leaves Inbox Artifacts active');
    assert.ok(await ev(`document.activeElement===document.querySelector('${root} [data-artifact-id="${hex}"]')`),area+' focus returns to row at '+width+' '+JSON.stringify(await ev(`({active:document.activeElement.outerHTML.slice(0,500),opener:window.__escapeOpener.outerHTML.slice(0,300),connected:window.__escapeOpener.isConnected})`)));
   }
  }
  console.log('PASS Escape closes only the artifact preview at 1280 and 390');
 }finally{if(author)await author.stop().catch(()=>{});await removeBoards(ev,[B]);await guard.restore();await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
