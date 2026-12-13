// #24552: one phone search, the last job clears New, artifact facts end with a fact.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {connect} = require('./agent_view_harness');
const {coralReady, framesJs} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 const checks=[];
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.addScriptToEvaluateOnNewDocument({source:`(()=>{localStorage.setItem('coral-theme','light');const real=fetch,json=b=>Promise.resolve(Response.json(b));window.fetch=(u,o)=>{const p=new URL(String(u),location.href).pathname;
   if(p==='/api/scheduled/jobs')return json({jobs:Array.from({length:14},(_,i)=>({id:i+1,name:'Daily check '+(i+1),prompt:'Check the project.',timezone:'UTC',agent_type:'claude',enabled:1,cron_expr:'0 9 * * *',next_fire_at:'2026-12-06T09:00:00Z'}))});
   if(p==='/api/workflows')return json({workflows:[]});
   if(p==='/api/team-artifacts')return json({artifacts:[1,2].map(i=>({id:String(i).padStart(64,'0'),name:'Notes '+i+'.md',media_type:'text/markdown',size:51,created_at:'2026-12-05T18:00:00Z',uri:'coral://artifacts/'+String(i).padStart(64,'0'),available:true,board_id:'test-team',team:'test-team',goal_id:i===2?2:null,goal_title:i===2?'A linked goal':null,uploader:'Builder'})),total:2,all:2,has_more:false,teams:[]});
   return real(u,o);};})()`});
  for(const width of [390,1280]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`window.switchNavTab('automations');true`);
   await waitFor(`document.querySelectorAll('#group-table-view button.dt-primary').length===14`,'jobs',15000);
   await ev(framesJs(5));
   const searches=await ev(`[...document.querySelectorAll('input[type=search]')].filter(e=>e.getClientRects().length).map(e=>e.placeholder)`);
   if(width===390){checks.push(['Automations search is folded',searches.length===0,searches]);
    const header=await ev(`(()=>{const bar=document.getElementById('top-phone-bar'),fields=document.querySelector('.phone-library-controls');return {title:bar.querySelector('.phone-bar-title').textContent,more:!!bar.querySelector('#phone-library-more'),primary:!!bar.querySelector('.phone-library-primary'),row:fields.getBoundingClientRect().height,find:!!bar.querySelector('.phone-bar-find')};})()`);
    checks.push(['compact top bar and 42 px filters',header.title==='Automations'&&header.more&&header.primary&&header.find&&header.row===42,header]);
   }
   await shot('automations-'+width);
   if(width===390){
    const end=await ev(`(async()=>{const last=[...document.querySelectorAll('#group-table-view button.dt-primary')].at(-1);let sc=last.parentElement;while(sc&&!(sc.scrollHeight>sc.clientHeight+4&&/(auto|scroll)/.test(getComputedStyle(sc).overflowY)))sc=sc.parentElement;sc=sc||document.scrollingElement;sc.scrollTop=sc.scrollHeight;await ${framesJs(2)};const row=last.closest('.dt-row,.ir-row,tr')||last;return {rowBottom:row.getBoundingClientRect().bottom,navTop:document.getElementById('phone-nav').getBoundingClientRect().top};})()`);
    checks.push(['last job clears bottom navigation',end.rowBottom<=end.navTop,end]);await shot('automations-end-'+width);
    await ev(`document.querySelector('#top-phone-bar .phone-bar-find').click()`);
    await waitFor(`!!document.querySelector('#top-phone-bar .phone-bar-search')?.getClientRects().length`,'library search opens');
    await ev(`(()=>{const q=[...document.querySelectorAll('.phone-bar-search')].find(e=>e.getClientRects().length);q.value='Daily check 14';q.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
    await waitFor(`document.querySelectorAll('#group-table-view button.dt-primary').length===1`,'phone search filters jobs',10000);
    await ev(`(()=>{const q=[...document.querySelectorAll('.phone-bar-search')].find(e=>e.getClientRects().length);q.value='';q.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);await waitFor(`document.querySelectorAll('#group-table-view button.dt-primary').length===14`,'clear phone search',10000);
   }
   await ev(`window.switchNavTab('docs');true`);await waitFor(`document.querySelectorAll('#docs-nav-list .row-btn').length>3`,'docs',15000);await ev(framesJs(5));
   const docs=await ev(`[...document.querySelectorAll('input[type=search]')].filter(e=>e.getClientRects().length).map(e=>e.placeholder)`);
   if(width===390)checks.push(['Docs has one search',docs.length===1,docs]);await shot('docs-'+width);
   if(width===390){await ev(`(()=>{const q=[...document.querySelectorAll('.phone-bar-search')].find(e=>e.getClientRects().length);q.value='Quickstart';q.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);await waitFor(`document.getElementById('docs-search').value==='Quickstart' && [...document.querySelectorAll('#docs-nav-list .row-btn')].filter(e=>e.getClientRects().length).some(e=>/Quickstart/i.test(e.textContent))`,'phone search reaches docs',10000);}
   await ev(`window.switchNavTab('hub-inbox');true`);await ev(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('artifacts')).then(()=>true)`);
   await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]').length===2`,'artifacts',15000);await ev(framesJs(5));
   const facts=await ev(`[...document.querySelectorAll('.artifact-fact-strip')].map(e=>e.innerText.trim())`);
   checks.push(['artifact facts have no dangling separator',facts.every(s=>!s.endsWith('·')),facts]);await shot('artifacts-'+width);
  }
  console.log(JSON.stringify(checks));if(!process.env.PHONE_LIST_BASELINE)assert.deepEqual(checks.filter(c=>!c[1]),[]);
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
