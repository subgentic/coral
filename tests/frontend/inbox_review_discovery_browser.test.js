// #23399: a clean page receives a real review through its feed; collapsed groups name files and their titles toggle.
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const team='review-find-'+Date.now().toString(36); let sid,name;
 const api=(method,path,body,headers)=>ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:${JSON.stringify(headers||{'Content-Type':'application/json'})},body:${body===undefined?'undefined':JSON.stringify(typeof body==='string'?body:JSON.stringify(body))}}).then(async r=>({status:r.status,body:await r.json().catch(()=>null)}))`);
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.addScriptToEvaluateOnNewDocument({source:"localStorage.setItem('coral-inbox-group-mode','goal');"});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
  await ev(`window.T.ws.connectCoralWs();true`);
  const launch=await api('POST','/api/sessions/launch',{working_dir:os.tmpdir(),agent_type:'terminal',display_name:'Review QA'});
  sid=launch.body.session_id;name=launch.body.session_name||launch.body.name;assert.ok(sid,JSON.stringify(launch));
  assert.ok((await api('POST',`/api/board/${team}/subscribe`,{subscriber_id:'Review QA',job_title:'Developer',session_name:name})).status<300);
  await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
  await waitFor(`!!document.querySelector('.needs-ledger')`,'clean Inbox loaded');
  const before=await ev(`Number(document.getElementById('nav-tab-hub-inbox-badge').textContent.replace('+',''))||0`);
  const filename='plan-'+team+'.md';
  const upload=await api('POST',`/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Approve+this+plan%3F`,'# Plan '+team,{'X-Artifact-Name':filename,'X-Artifact-Media-Type':'text/markdown'});
  assert.equal(upload.status,201,JSON.stringify(upload));
  await waitFor(`Number(document.getElementById('nav-tab-hub-inbox-badge').textContent.replace('+',''))>=${before+1}&&[...document.querySelectorAll('.needs-ledger .nl-file')].some(r=>r.textContent.includes(${JSON.stringify(filename)}))`,'live feed raises Inbox badge and adds real review without reload',8000);
  console.log('PASS clean page live feed raises badge and list within 8 seconds');
  for(const width of [1280,390]) for(const theme of ['light','dark']) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','settings');
   await ev(`(()=>{document.documentElement.dataset.theme=${JSON.stringify(theme)};const original=window.fetch.bind(window),json=b=>Promise.resolve(Response.json(b));const rows=[1,2].map(n=>({id:String(n).repeat(64),uri:'coral://artifacts/'+String(n).repeat(64),name:n===1?'plan.md':'QA report.md',produced_by:'Developer',session_id:'producer-'+n,available:true,tags:['for review'],created_at:new Date().toISOString(),goal_id:n,goal_title:n===1?'Build the app':'Check the app',series_id:'review-'+n,version:1}));window.fetch=(url,o)=>{const u=new URL(String(url),location.href);if(u.pathname==='/api/team-artifacts')return json(window.__reviewFixturePage(u,location.href,{'${team}':rows}));return original(url,o);};return true})()`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
   await waitFor(`document.querySelectorAll('.needs-ledger .nl-goal').length===2`,'two review-only goal groups');
   const head=`[...document.querySelectorAll('.needs-ledger .nl-goal')].find(h=>h.textContent.includes('Build the app'))`;
   assert.match(await ev(`${head}.textContent`),/1 to review: plan\.md/,'collapsed goal names review file');
   assert.equal(await ev(`${head}.querySelector('.nl-group-toggle').getAttribute('aria-expanded')`),'false');
   await ev(`${head}.querySelector('.ir-name').click();true`);
   await waitFor(`${head}.querySelector('.nl-group-toggle').getAttribute('aria-expanded')==='true'`,'goal title expands group');
   assert.equal(await ev(`document.querySelector('.top-nav-tab.active')?.dataset.arg`),'hub-inbox','title stays in Inbox');
   await ev(`${head}.querySelector('.ir-name').click();true`);
   await waitFor(`${head}.querySelector('.nl-group-toggle').getAttribute('aria-expanded')==='false'`,'goal title collapses group');
   assert.ok(await ev(`[...${head}.querySelectorAll('.ir-link')].some(b=>b.textContent==='Open goal'&&b.getClientRects().length)`),'separate Open goal link is visible');
   assert.equal(await ev(`document.documentElement.scrollWidth>innerWidth`),false,'no horizontal overflow');
   if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/review-discovery-${width}-${theme}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
   await ev(`[...${head}.querySelectorAll('.ir-link')].find(b=>b.textContent==='Open goal').click();true`);
   await waitFor(`location.pathname==='/inbox/goals/${team}/1'`,'separate link opens the selected goal');
  }
 } finally {
  if(sid)await api('POST',`/api/sessions/live/${encodeURIComponent(name||'')}/kill`,{agent_type:'terminal',session_id:sid}).catch(()=>{});
  await removeBoards(ev,[team]).catch(()=>{});await client.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
