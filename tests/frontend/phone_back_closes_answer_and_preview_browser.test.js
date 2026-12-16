// Task #26992 (v2.1.48 phone walk, MUST M3): on a phone the browser's Back closed neither the Answer box nor the Artifacts preview: it left the page for Activity or Goals and the half-typed reply was
// lost. Back closes the box or the preview first (overlay_history.js, as the artifact viewer does), and a typed reply waits for its question until the page is reloaded or it is sent.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {launchStandIn} = require('./helpers/stand_in_agent');
const {guardSettings} = require('./helpers/settings_guard');
const {removeBoards} = require('./helpers/board_cleanup');
const {coralReady, framesJs} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const guard=await guardSettings(), B='phone-back-'+Date.now().toString(36);let author;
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
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});await Emulation.setTouchEmulationEnabled({enabled:true});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
  // The Answer box. The question and the reply routes are stubbed; the question stays listed after a send, so it can be opened again.
  await ev(`(() => { window.__asks = [{ board: '${B}', board_label: '${B}', kind: 'ask', id: 71, asker: 'Orchestrator', text: 'Which of the two designs should we build first?', at: new Date(Date.now() - 60000).toISOString() }]; window.__posts = []; const orig = window.fetch.bind(window);
    window.fetch = (u, o) => { const url = String(u), json = b => Promise.resolve(Response.json(b));
      if (url === '/api/operator-asks') return json(window.__asks);
      if (/^\\/api\\/board\\/[^/]+\\/(?:messages|asks\\/\\d+\\/answer)$/.test(url) && o && o.method === 'POST') { window.__posts.push(JSON.parse(o.body)); return json({ id: 99 }); }
      return orig(u, o); }; return true; })()`);
  await ev(`window.switchNavTab('hub-inbox'); true`);
  const open = `document.querySelector('button[aria-label="Answer the question of Orchestrator"]')`, BOX = `document.querySelector('dialog.inbox-ask-dialog[open] .inbox-ask-box')`;
  await waitFor(`!!${open}`, 'the question row', 10000);
  const here = () => ev(`({ path: location.pathname + location.hash, folder: document.getElementById('group-table-view')?.dataset.group || '' })`);
  const before = await here();
  const answer = async what => { await ev(`${open}.click(); true`); await waitFor(`!!${BOX}`, what, 8000); };
  await answer('the Answer box');
  await ev(`(() => { const b = ${BOX}; b.value = 'half a reply'; b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await ev(`history.back(); true`);
  await waitFor(`!document.querySelector('dialog.inbox-ask-dialog')`, 'Back closes the Answer box', 6000);
  await ev(framesJs(3));
  assert.deepEqual(await here(), before, 'Back closed the box only: the page stays on Needs you');
  await answer('the box again');
  assert.equal(await ev(`${BOX}.value`), 'half a reply', 'the reply waits for its question');
  await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog button')].find(b => b.textContent.trim() === 'Close').click(); true`);
  await waitFor(`!document.querySelector('dialog.inbox-ask-dialog') && !history.state?.coralOverlay`, 'Close gives its history entry back', 6000);
  await answer('the box after Close');
  await ev(`document.querySelector('dialog.inbox-ask-dialog .inbox-ask-send').click(); true`);
  await waitFor(`window.__posts.length === 1 && !document.querySelector('dialog.inbox-ask-dialog') && !history.state?.coralOverlay`, 'the reply is sent', 8000);
  // The sent question has left the list, so the same question opens the box again directly.
  await ev(`import((window.__coralStatic||'/static/')+'operator_ask_dialog.js').then(m => m.openAskDialog(window.__asks[0])); true`);
  await waitFor(`!!${BOX}`, 'the box after the send', 8000);
  assert.equal(await ev(`${BOX}.value`), '', 'a sent reply is not a draft');
  await ev(`history.back(); true`);
  await waitFor(`!document.querySelector('dialog.inbox-ask-dialog')`, 'closed again', 6000);
  // The preview pane, on the team page and in the Inbox.
  for (const area of ['team', 'inbox']) {
    if (area === 'team') await ev(`window.openTeamPage('${B}',{tab:'artifacts'})`);
    else {
      await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'state.js').then(({state})=>state.inboxShowing).then(()=>import((window.__coralStatic||'/static/')+'inbox_tab.js')).then(m=>m.selectInboxTab('artifacts'))`);
      await ev(`import((window.__coralStatic||'/static/')+'inbox_artifacts.js').then(m=>m.setArtifactSearch('${B}'))`);
    }
    const root = area === 'team' ? '#team-page-view' : '.inbox-artifacts-list', pane = area === 'team' ? '#detail-pane' : '.inbox-detail-pane';
    await waitFor(`document.querySelector('${root} [data-artifact-id="${hex}"]')?.getClientRects().length>0`, area + ' row', 10000);
    const was = await here();
    for (const round of ['Back', 'Back after its close button']) {
      await ev(`(()=>{const row=document.querySelector('${root} [data-artifact-id="${hex}"]');(row.matches('button,a')?row:(row.querySelector('.ir-name,.dt-primary')||row)).click();})()`);
      await waitFor(`document.querySelector('${pane} .detail-doc')?.textContent.includes('Paragraph 179')`, area + ' preview', 10000);
      if (round !== 'Back') {
        await ev(`document.querySelector('${pane} .detail-close').click(); true`);
        await waitFor(`document.querySelector('${pane}').hidden && !history.state?.coralOverlay`, area + ': the close button gives the entry back', 6000);
      } else {
        await ev(`history.back(); true`);
        await waitFor(`!document.querySelector('${pane}') || document.querySelector('${pane}').hidden`, area + ': Back closes the preview', 6000);
        await ev(framesJs(3));
        assert.deepEqual(await here(), was, area + ': Back closed the preview only');
        assert.ok(await ev(`!!document.querySelector('${root} [data-artifact-id="${hex}"]')?.getClientRects().length`), area + ': the list is still there');
      }
    }
  }
  console.log('PASS Back closes the Answer box and the preview first at 390; the typed reply is kept until it is sent');
 }finally{if(author)await author.stop().catch(()=>{});await removeBoards(ev,[B]);await guard.restore();await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
