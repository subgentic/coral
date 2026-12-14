// #24543: counts follow their sources before and after page navigation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { install: installTP, seed } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const team = 'count-consistency' + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const shot = async name => { if (!process.env.CORAL_SCREENSHOT_DIR) return; fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true}); const s=await Page.captureScreenshot({format:'png'}); fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR, name+'.png'),Buffer.from(s.data,'base64')); };
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.addScriptToEvaluateOnNewDocument({source:`(() => { localStorage.setItem('coral-theme','light'); const real=window.fetch, json=b=>Promise.resolve(Response.json(b));
   window.__countReads=[];
   window.fetch=(u,o)=>{const url=new URL(String(u),location.href),p=url.pathname;window.__countReads.push(p+url.search);
    if(p==='/api/sessions/history/counts')return json({all:8,active:7,group:1,notes:0,starred:0,archived:0,by_agent_type:{claude:8},tags:[]});
    if(p==='/api/sessions/history'){const n=url.searchParams.has('active')?7:8;return json({total:n,sessions:Array.from({length:n},(_,i)=>({session_id:'chat-'+i,title:'Conversation '+(i+1),agent_name:'Builder '+i,source_type:'claude',active:i<7,updated_at:'2026-12-05T18:00:00Z'}))});}
    if(p==='/api/skills')return json({skills:[1,2,3].map(i=>({id:'skill-'+i,name:'Review skill '+i,version:'1',status:'pending',publisher_team:'${team}',publisher_agent:'Builder',created_at:'2026-12-05T18:00:00Z'}))});
    if(p==='/api/team-artifacts' && url.searchParams.get('waiting')==='1')return json({total:0,artifacts:[],partial:false,truncated:false,failed_boards:[]});
    return real(u,o);
   };
  })()`});
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/agents'}); await Page.loadEventFired(); await install(); await coralReady(ev);
  await installTP(ev); await seed(ev,team);
  // The count refresh runs at idle after paint. Await its independent artifact read as proof the background pass ran.
  await waitFor(`window.__countReads.some(p=>p.startsWith('/api/team-artifacts?')&&p.includes('waiting=1'))`,'background attention read',15000);
  await ev(`import((window.__coralStatic||'/static/')+'review_counts.js').then(m=>Promise.all([m.refreshCounts(),m.refreshSkills?.()])).then(()=>true)`);
  const before=await ev(`document.getElementById('nav-tab-hub-inbox-badge').textContent`);
  await shot('counts-1280-off-inbox');
  await Emulation.setDeviceMetricsOverride({width:390,height:900,deviceScaleFactor:1,mobile:true});await shot('counts-390-off-inbox');
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic||'/static/')+'state.js').then(m=>m.state.inboxShowing).then(()=>true)`);
  await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
  await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent==='3'`,'three skill approvals',15000);
  await shot('counts-1280-inbox');
  await Emulation.setDeviceMetricsOverride({width:390,height:900,deviceScaleFactor:1,mobile:true});await shot('counts-390-inbox');
  const result={off:before,on:await ev(`document.getElementById('nav-tab-hub-inbox-badge').textContent`)};
  for(const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
   await ev(`window.openTeamPage('${team}',{tab:'goals'})`);
   await waitFor(`document.querySelector('#team-tab-needs .team-tab-count')?.textContent==='3'`,'team counts skills',12000);
   await shot('counts-'+width+'-team');
   await ev(`window.openTeamPage('${team}',{tab:'tasks',item:1})`);
   await waitFor(`location.pathname.includes('/tasks/1')`,'task page',12000);
   result['task'+width]=await ev(`document.querySelector('#team-tab-needs .team-tab-count').textContent`);
   await shot('counts-'+width+'-task');
  }
  for(const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
   await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic||'/static/')+'state.js').then(m=>m.state.inboxShowing).then(()=>true)`);
   for(const [folder,n] of [['chats',8],['chats-active',7],['chats',8]]) {
    await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('${folder}')).then(()=>true)`);
    try { await waitFor(`document.querySelector('#group-table-view .session-group-count')?.textContent==='${n}'`,'chat folder total '+folder,10000); } catch (e) { console.error('COUNT_DIAGNOSTIC', await ev(`JSON.stringify({path:location.pathname,nav:document.body.dataset.navTab,group:document.getElementById('group-table-view')?.dataset.group,head:document.querySelector('#group-table-view')?.innerText.slice(0,1500),reads:window.__countReads})`)); throw e; }
    assert.equal(await ev(`import((window.__coralStatic||'/static/')+'mailbox_chats.js').then(m=>m.shownCount('${folder}'))`),n,'header and folder use the same total');
    await shot('counts-'+width+'-'+folder);
   }
  }
  console.log('COUNTS',JSON.stringify(result));
  if(!process.env.COUNTS_BASELINE)assert.equal(before,'3','Skills count is available before Inbox has ever opened');
  assert.equal(result.task1280,'3');assert.equal(result.task390,'3');
 } finally {await removeBoards(ev,[team]).catch(()=>{});await client.close();}
 console.log('PASS counts agree across pages');
})().catch(e=>{console.error(e);process.exitCode=1;});
