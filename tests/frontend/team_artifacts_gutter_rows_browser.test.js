// task #22795 (Codex Designer, kept open after #22447's round 4): mock v4 differences of the team Artifacts tab. At 390 the table is the mock's 368 px wide (x 11 to 379) and a row about 86 px tall (it was x 0 to 390, 90 px);
// and at 1280 with 200% text the team's tabs are one width: a Knowledge page that scrolls took 4 px from itself (scrollbar), so Board was 652 px and Knowledge 648. Drives Chrome over CDP.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');const {coralReady}=require('./helpers/wait');const BASE=require('./test_base').BASE;
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD + require('./helpers/row_mode_fixture').COMPACT});
 for(const [width,height,mobile,zoom] of [[390,844,true,1],[1280,800,false,2]]){
 await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
 await ev(`(()=>{const R=window.fetch;window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;const json=b=>Promise.resolve(Response.json(b));if(p.includes('/artifacts')&&p.startsWith('/api/board/'))return json({project:'layout-team',artifacts:[{name:'index.html',uri:'coral://artifacts/'+ 'a'.repeat(64),size:10800,tags:['approved'],created_at:new Date().toISOString()},{name:'project-overview-and-installation-notes.md',uri:'coral://artifacts/'+'b'.repeat(64),size:512,tags:[],created_at:new Date().toISOString()}],has_more:false});if(p.startsWith('/api/teams/detail/'))return json({working_dir:'/work/layout-team',name:'layout-team',board_name:'layout-team',agents:[]});if(p==='/api/system/artifact-store/kept')return json({kept:[]});return R(u,o)};return true})()`);
 await ev(`document.documentElement.style.fontSize='${zoom*16}px';true`);
 const widths={};
 for(const tab of ['artifacts','messages','knowledge']){
  await ev(`(async()=>{await window.openTeamPage('layout-team',{tab:${JSON.stringify(tab)}});return true})()`);
  await waitFor(`!!document.querySelector('#team-panel-${tab}') && !document.getElementById('team-panel-${tab}').hidden && ${tab==='artifacts'?`document.querySelectorAll('#team-panel-artifacts .ir-row').length>=2`:'true'}`,tab+' tab',10000);
  await new Promise(r=>setTimeout(r,400)); // sleep-ok: the tab settles (its toolbar wraps at 200% text) before it is measured
  widths[tab]=await ev(`(()=>{const p=document.getElementById('team-panel-${tab}'),b=p.getBoundingClientRect(),t=p.querySelector('.inbox-artifacts-table'),tb=t&&t.getBoundingClientRect();return{panel:Math.round(b.width*10)/10,left:tb&&Math.round(tb.left*10)/10,right:tb&&Math.round(tb.right*10)/10,rows:[...p.querySelectorAll('.ir-row')].map(r=>Math.round(r.getBoundingClientRect().height))}})()`);
 }
 if(width===390){const a=widths.artifacts;assert.ok(Math.abs(a.left-11)<=1&&Math.abs(a.right-379)<=1,`390: the table is x 11 to 379 (mock v4): ${JSON.stringify(a)}`);await ev(`window.openTeamPage('layout-team',{tab:'artifacts'});true`);await require('./helpers/row_mode_fixture').assertArtifacts(ev, '#team-panel-artifacts', width);}
 else{assert.match(await ev(`getComputedStyle(document.querySelector('.team-page-scroll')).scrollbarGutter`),/stable/,'the team page reserves its scrollbar gutter, so a tab whose content scrolls is not 4 px narrower than the rest');assert.ok(widths.artifacts.panel===widths.messages.panel&&widths.messages.panel===widths.knowledge.panel,`1280 at 200% text: Artifacts, Board and Knowledge are one width: ${JSON.stringify(widths)}`);}
 }
 await ev(`document.documentElement.style.fontSize='';true`);
 console.log('PASS the team Artifacts phone table is the mock\'s width and row height, and the tabs are one width at 200% text');
}finally{await ev(`fetch('/api/board/layout-team',{method:'DELETE'}).then(r=>r.status)`).catch(()=>{});await client.close()}})().catch(e=>{console.error(e);process.exitCode=1});
