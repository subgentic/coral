// #26563: an artifact availability update must keep the document being read.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {connect} = require('./agent_view_harness');
const {launchStandIn} = require('./helpers/stand_in_agent');
const {guardSettings} = require('./helpers/settings_guard');
const {removeBoards} = require('./helpers/board_cleanup');
const {coralReady, framesJs} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const guard=await guardSettings(), B='preview-refresh-'+Date.now().toString(36);let author;
 const request=async(method,p,body)=>{const r=await fetch(BASE+p,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,data:await r.json().catch(()=>({}))};};
 const person=(method,p,body)=>ev(`fetch(${JSON.stringify(p)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body===undefined?'undefined':JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json().catch(()=>({}))}))`);
 const upload=async(name,text)=>{const r=await fetch(BASE+`/api/agent/artifacts?session_id=${author.sid}${name.endsWith("-reading.md")?"&tag=for+review&question=Read+this%3F":""}`,{method:'POST',headers:{'X-Coral-Session-Token':author.token,'Content-Type':'application/octet-stream','X-Artifact-Name':name,'X-Artifact-Media-Type':'text/markdown'},body:Buffer.from(text)});const d=await r.json();assert.equal(r.status,201,JSON.stringify(d));return String(d.digest||d.hex||d.id).replace(/^sha256:/,'');};
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 try{
  assert.ok(process.env.CORAL_TEST_DATA_DIR,'isolated runner only');
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
  await request('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Preview Writer',job_title:'Writer'});
  author=await launchStandIn((m,p,b)=>request(m,p,p==='/api/sessions/launch'?{...b,board_id:B}:b),{displayName:'Preview Writer'});
  const reply=await(await fetch(BASE+'/api/sessions/live')).json(),live=(Array.isArray(reply)?reply:reply.sessions||[]).find(s=>s.session_id===author.sid);assert.ok(live);
  await request('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Preview Writer',job_title:'Writer',session_name:`${live.agent_type}-${author.sid}`});
  const hex=await upload(B+'-reading.md','# Reading '+B+'\n\n'+Array.from({length:180},(_,i)=>`Paragraph ${i}: Keep this document open while the team works.\n\n`).join(''));
  const saved=await person('POST',`/api/board/${B}/artifacts/${hex}/review`,{decision:'save'});assert.equal(saved.status,200,JSON.stringify(saved));
  await ev(`import((window.__coralStatic||'/static/')+'artifacts_feed.js').then(m=>m.publishArtifactsRev({'${B}':1}))`);
  let rev=1;
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
   await ev(`import((window.__coralStatic||'/static/')+'state.js').then(({state})=>{state.hub=true;state.servers=[{id:'quiet-peer',label:'Quiet peer',status:'offline',owner:false,artifacts_all_rev:1}];})`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'state.js').then(({state})=>state.inboxShowing).then(()=>import((window.__coralStatic||'/static/')+'inbox_tab.js')).then(m=>m.selectInboxTab('artifacts'))`);
   await waitFor(`document.querySelector('.inbox-artifacts-list')?.getClientRects().length>0`,'Inbox artifacts',10000);
   await ev(`import((window.__coralStatic||'/static/')+'inbox_artifacts.js').then(m=>m.setArtifactSearch('${B}'))`);
   await waitFor(`document.querySelector('.inbox-artifacts-list [data-artifact-id="${hex}"]')?.getClientRects().length>0`,'real uploaded file',15000);
   await ev(`document.querySelector('[data-artifact-id="${hex}"]').click()`);
   await waitFor(`document.querySelector('.inbox-detail-pane .detail-doc')?.textContent.includes('Paragraph 179')`,'long real preview at '+width,10000).catch(async e=>{console.error('preview diagnostics',await ev(`({panes:[...document.querySelectorAll('.inbox-detail-pane')].map(p=>({hidden:p.hidden,text:p.textContent.slice(0,1500)})),group:document.querySelector('#group-table-view')?.dataset.group,rows:[...document.querySelectorAll('.inbox-artifacts-list [data-artifact-id]')].map(r=>r.dataset.artifactId)})`));throw e;});
   await ev(`(()=>{const p=document.querySelector('.inbox-detail-pane');window.__readingPane=p;window.__readingDoc=p.querySelector('.detail-doc');window.__readingScroll=p.querySelector('.detail-body');window.__readingScroll.scrollTop=450;[...p.querySelectorAll('.detail-back,.detail-close')].find(b=>b.getClientRects().length).focus();window.__readingFocus=document.activeElement;})()`);
   const before=await ev(`window.__readingScroll.scrollTop`);assert.ok(before>100,'preview actually scrolls');assert.ok(await ev(`window.__readingFocus!==document.body`),'a visible preview control has focus');await shot('inbox-'+width+'-before-refresh');
   const busy=await upload(B+'-busy-'+width+'.md','# New work '+B+' '+width);
   // The backend upload is real. Deliver a Hub availability envelope's changed
   // inventory revision through the same state + folder refresh entry points.
   await ev(`import((window.__coralStatic||'/static/')+'state.js').then(({state})=>{state.servers[0].artifacts_all_rev++;}).then(()=>import((window.__coralStatic||'/static/')+'sidebar_groups.js')).then(m=>m.refreshGroupTable('hub-inbox'))`);
   await ev(`import((window.__coralStatic||'/static/')+'artifacts_feed.js').then(m=>m.publishArtifactsRev({'${B}':${++rev}}))`);
   await waitFor(`!!document.querySelector('[data-artifact-id="${busy}"]')`,'new upload updates rows',10000);
   await ev(framesJs(3));await shot('inbox-'+width+'-after-refresh');
   assert.ok(await ev(`window.__readingPane.isConnected&&!window.__readingPane.hidden`),'availability refresh keeps the original preview open');
   assert.ok(await ev(`window.__readingDoc===document.querySelector('.inbox-detail-pane .detail-doc')&&window.__readingDoc.textContent.includes('Reading ${B}')`),'same document');
   assert.equal(await ev(`window.__readingScroll.scrollTop`),before,'document scroll retained');
   assert.ok(await ev(`document.activeElement===window.__readingFocus`),'preview focus retained');
   await ev(`import((window.__coralStatic||'/static/')+'detail_pane.js').then(m=>m.closeDetailPane())`);
   await ev(`import((window.__coralStatic||'/static/')+'state.js').then(({state})=>{state.hub=false;state.servers=[];}).then(()=>window.openTeamPage('${B}',{tab:'artifacts'}))`);
   await waitFor(`!!document.querySelector('#team-page-view [data-artifact-id="${hex}"]')`,'team artifact row',10000);
   await ev(`document.querySelector('#team-page-view [data-artifact-id="${hex}"]').click()`);
   await waitFor(`document.querySelector('#detail-pane .detail-doc')?.textContent.includes('Paragraph 179')`,'team preview',10000);
   await ev(`(()=>{window.__teamPane=document.getElementById('detail-pane');window.__teamDoc=window.__teamPane.querySelector('.detail-doc');window.__teamScroll=window.__teamPane.querySelector('.detail-body');window.__teamScroll.scrollTop=350;window.__teamPane.querySelector('.detail-close').focus();window.__teamFocus=document.activeElement;})()`);
   const teamTop=await ev(`window.__teamScroll.scrollTop`);assert.ok(teamTop>100);
   const newTeamFile=await upload(B+'-team-busy-'+width+'.md','Team work '+B+' '+width);
   await ev(`import((window.__coralStatic||'/static/')+'artifacts_feed.js').then(m=>m.publishArtifactsRev({'${B}':${++rev}}))`);
   await waitFor(`!!document.querySelector('#team-page-view [data-artifact-id="${newTeamFile}"]')`,'team rows refresh',10000);
   assert.ok(await ev(`!window.__teamPane.hidden&&window.__teamDoc===window.__teamPane.querySelector('.detail-doc')`),'team preview retained');
   assert.equal(await ev(`window.__teamScroll.scrollTop`),teamTop,'team document scroll');assert.ok(await ev(`document.activeElement===window.__teamFocus`),'team focus');
   await shot('team-'+width+'-after-refresh');
   await ev(`import((window.__coralStatic||'/static/')+'detail_pane.js').then(m=>m.closeDetailPane())`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('saved'))`);
   await waitFor(`[...document.querySelectorAll('.saved-ledger .sl-file .ir-name')].some(n=>n.textContent.includes('${B}-reading'))`,'Saved uploaded file',10000);
   await ev(`[...document.querySelectorAll('.saved-ledger .sl-file .ir-name')].find(n=>n.textContent.includes('${B}-reading')).click()`);
   await waitFor(`document.querySelector('#artifact-viewer .artifact-viewer-markdown')?.textContent.includes('Paragraph 179')&&!document.getElementById('artifact-viewer').classList.contains('av-opening')`,'Saved file viewer',10000);
   await ev(`(()=>{window.__savedDoc=document.querySelector('#artifact-viewer .artifact-viewer-markdown');window.__savedScroll=document.querySelector('#artifact-viewer .artifact-viewer-body');window.__savedScroll.scrollTop=300;document.querySelector('.artifact-viewer-close').focus();window.__savedFocus=document.activeElement;})()`);
   const savedTop=await ev(`window.__savedScroll.scrollTop`);assert.ok(savedTop>100,'Saved preview scrolls');
   await upload(B+'-saved-busy-'+width+'.md','Saved background work '+B+' '+width);
   await ev(`import((window.__coralStatic||'/static/')+'artifacts_feed.js').then(m=>m.publishArtifactsRev({'${B}':${++rev}})).then(()=>import((window.__coralStatic||'/static/')+'sidebar_groups.js')).then(m=>m.refreshGroupTable('hub-inbox'))`);
   await ev(framesJs(3));
   assert.ok(await ev(`window.__savedDoc.isConnected&&document.activeElement===window.__savedFocus`),'Saved viewer and focus survive list redraw');assert.equal(await ev(`window.__savedScroll.scrollTop`),savedTop,'Saved document scroll');
   await shot('saved-'+width+'-after-refresh');await ev(`document.querySelector('.artifact-viewer-close').click()`);
   await ev(`(async()=>{const {state}=await import((window.__coralStatic||'/static/')+'state.js');state.currentSession={type:'live',name:${JSON.stringify(author.name)},session_id:'${author.sid}',board_project:'${B}',working_directory:'/tmp'};const {showView}=await import((window.__coralStatic||'/static/')+'utils.js');showView('live-session-view');const side=document.getElementById('agentic-state');side.classList.remove('collapsed');const f=await import((window.__coralStatic||'/static/')+'changed_files.js');f.initFileSearch();f.syncFilesViewerSession();document.getElementById('agentic-tab-artifacts').click();})()`);
   await waitFor(`!!document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary')`,'agent artifacts',10000);
   await ev(`document.querySelector('#agentic-panel-artifacts [data-key="${hex}"] .dt-primary').click()`);
   await waitFor(`document.getElementById('preview-body')?.textContent.includes('Paragraph 179')`,'agent file preview',10000);
   await ev(`(()=>{window.__agentDoc=document.getElementById('preview-body');let e=window.__agentDoc;while(e&&!(e.scrollHeight>e.clientHeight+20&&/(auto|scroll)/.test(getComputedStyle(e).overflowY)))e=e.parentElement;if(!e)throw Error('No agent preview scroller');window.__agentScroll=e;e.scrollTop=200;document.querySelector('#preview-pane button').focus();window.__agentFocus=document.activeElement;})()`);
   const agentTop=await ev(`window.__agentScroll.scrollTop`);assert.ok(agentTop>50,'agent preview scrolls');
   const agentBusy=await upload(B+'-agent-busy-'+width+'.md','Agent background work '+B+' '+width);
   await ev(`import((window.__coralStatic||'/static/')+'team_artifacts_page.js').then(m=>m.loadArtifacts({keep:true}))`);
   await waitFor(`!!document.querySelector('#agentic-panel-artifacts [data-key="${agentBusy}"]')`,'agent rows refresh',10000);
   assert.ok(await ev(`window.__agentDoc===document.getElementById('preview-body')&&window.__agentDoc.textContent.includes('Paragraph 179')&&document.activeElement===window.__agentFocus`),'agent same preview and focus');assert.equal(await ev(`window.__agentScroll.scrollTop`),agentTop,'agent document scroll');
   assert.ok(await ev(`document.querySelector('#agentic-panel-artifacts [data-key="${hex}"]')?.getAttribute('aria-current')==='true'`),'agent selected file remains marked');
   await shot('agent-'+width+'-after-refresh');await ev(`window.closeAllPreviewTabs()`);


  }
  await ev(`window.openTeamPage('${B}',{tab:'artifacts'})`);
  await waitFor(`!!document.querySelector('#team-page-view [data-artifact-id="${hex}"]')`,'team before delete',10000);
  await ev(`document.querySelector('#team-page-view [data-artifact-id="${hex}"]').click()`);
  await waitFor(`document.querySelector('#detail-pane .detail-doc')?.textContent.includes('Paragraph 179')`,'preview before deletion',10000);
  const deleted=await person('DELETE',`/api/artifacts/${hex}`);assert.equal(deleted.status,200,JSON.stringify(deleted));
  await ev(`import((window.__coralStatic||'/static/')+'artifacts_feed.js').then(m=>m.publishArtifactsRev({'${B}':${++rev}}))`);
  await waitFor(`document.querySelector('#detail-pane .detail-doc')?.textContent.includes('no longer available')`,'confirmed deletion explained in preview',10000);
  assert.ok(await ev(`!document.getElementById('detail-pane').hidden&&document.querySelector('#detail-pane .detail-title').textContent.includes('reading.md')`),'deleted file keeps its named pane');
  await shot('deleted-file-notice');
  console.log('PASS 1280 and 390: busy-board availability retains artifact preview, document, scroll and focus');
 }finally{if(author)await author.stop().catch(()=>{});await removeBoards(ev,[B]);await guard.restore();await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
