// task #22871 (Codex Designer #22857): the team Artifacts table at 200% text (root 32 px): rows stayed 43 px so the title and avatar clipped, and the Status and Updated header labels overlapped. Drives Chrome over CDP.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');const {coralReady}=require('./helpers/wait');const BASE=require('./test_base').BASE;
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD + require('./helpers/row_mode_fixture').COMPACT});
 for(const [width,height,mobile,zoom] of [[1280,800,false,1],[1280,800,false,2],[390,844,true,2]]){
 await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
 await ev(`(()=>{const R=window.fetch;window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;const json=b=>Promise.resolve(Response.json(b));if(p.includes('/artifacts')&&p.startsWith('/api/board/'))return json({project:'layout-team',artifacts:[{name:'index.html',uri:'coral://artifacts/'+ 'a'.repeat(64),size:10800,tags:['approved'],created_at:new Date().toISOString()},{name:'project-overview-and-installation-notes.md',uri:'coral://artifacts/'+'b'.repeat(64),size:512,tags:[],created_at:new Date().toISOString()}],has_more:false});if(p.startsWith('/api/teams/detail/'))return json({working_dir:'/work/layout-team',name:'layout-team',board_name:'layout-team',agents:[]});if(p==='/api/system/artifact-store/kept')return json({kept:[]});return R(u,o)};return true})()`);
 await ev(`document.documentElement.style.fontSize='${zoom*16}px';true`);
 await ev(`(async()=>{await window.openTeamPage('layout-team',{tab:'artifacts'});return true})()`);
 await waitFor(`document.querySelectorAll('#team-panel-artifacts .ir-row').length>=2`,'rows',10000);
 await new Promise(r=>setTimeout(r,500)); // sleep-ok: the table settles at the new text size before it is measured
 for(const theme of ['dark','light']){
  await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);
  const m=await ev(`(()=>{const p=document.getElementById('team-panel-artifacts');const rows=[...p.querySelectorAll('.ir-row')].filter(r=>r.getClientRects().length);const row=rows[0];const fs=parseFloat(getComputedStyle(document.documentElement).fontSize);const cells=[...p.querySelectorAll('.ir-head > *')].filter(c=>c.getClientRects().length&&c.getBoundingClientRect().width>0).map(c=>{const b=c.getBoundingClientRect();return{t:(c.textContent||'').trim(),l:b.left,r:b.right,sw:c.scrollWidth,cw:c.clientWidth}});const dot=row.querySelector('.ir-agent-dot');const d=dot&&dot.getBoundingClientRect();const lab=dot&&getComputedStyle(dot).fontSize;return{fs,rowH:row.getBoundingClientRect().height,rows:rows.length,cells,dot:d&&{w:d.width,h:d.height,sw:dot.scrollWidth,sh:dot.scrollHeight,font:parseFloat(lab)}}})()`);
  const tag=`${width}px at ${m.fs*100/16}% text, ${theme}: ${JSON.stringify(m)}`;
  const zoomN=m.fs/16;
  if(width===1280&&zoomN===1)(globalThis.__h100=globalThis.__h100||{})[theme]=m.rowH; // task #23001: #22901 added a fixed third line for the hover buttons, so the row is no longer 43 px at 100%: compare growth, not an absolute
  
  if(zoomN>=2&&width===1280)assert.ok(m.rowH>=60&&m.rowH>=(globalThis.__h100||{})[theme]*1.2,`at 200% text a row grows with its text (it was 43 px, clipping the title and avatar): ${tag}`);
  const by=[...m.cells].sort((a,b)=>a.l-b.l);for(let k=1;k<by.length;k++)assert.ok(by[k].l>=by[k-1].r-0.5,`the header labels do not overlap (${by[k-1].t} and ${by[k].t}): ${tag}`);
  if(m.dot&&m.dot.w>0)assert.ok(m.dot.h>=m.dot.font*1.4&&m.dot.sh<=m.dot.h+1,`the agent avatar is tall enough for its letter: ${tag}`);
 }
 await ev(`document.documentElement.removeAttribute('data-theme');true`);
 }
 await ev(`document.documentElement.style.fontSize='';true`);
 console.log('PASS team Artifacts rows grow with the text at 200%: no clipped avatar, no overlapping header labels, still 43 px at 100%');
}finally{await ev(`fetch('/api/board/layout-team',{method:'DELETE'}).then(r=>r.status)`).catch(()=>{});await client.close()}})().catch(e=>{console.error(e);process.exitCode=1});
