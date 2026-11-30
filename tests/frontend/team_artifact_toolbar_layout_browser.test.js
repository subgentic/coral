// #16666: team artifact actions align with content; no separate hidden-columns band.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {connect}=require('./agent_view_harness');const {coralReady}=require('./helpers/wait');const {setTheme}=require('./helpers/contrast');const BASE=require('./test_base').BASE;
const before=process.env.CORAL_LAYOUT_BEFORE==='1';
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();try{
 const failures=[];
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 for(const width of [1440,390])for(const theme of ['light','dark']){
 await Emulation.setDeviceMetricsOverride({width,height:1000,deviceScaleFactor:1,mobile:width===390});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);await setTheme(ev,theme);
 await ev(`(()=>{const R=window.fetch;window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;const json=b=>Promise.resolve(Response.json(b));if(p.includes('/artifacts')&&p.startsWith('/api/board/'))return json({project:'layout-team',artifacts:[{name:'index.html',uri:'coral://artifacts/'+ 'a'.repeat(64),size:10800,tags:['approved'],created_at:new Date().toISOString()},{name:'project-overview-and-installation-notes.md',uri:'coral://artifacts/'+'b'.repeat(64),size:512,tags:[],created_at:new Date().toISOString()}],has_more:false});if(p.startsWith('/api/teams/detail/'))return json({working_dir:'/work/layout-team',name:'layout-team',board_name:'layout-team',agents:[]});if(p==='/api/system/artifact-store/kept')return json({kept:[]});return R(u,o)};return true})()`);
 await ev(`(async()=>{await window.openTeamPage('layout-team',{tab:'artifacts'});return true})()`);
 await waitFor(`document.querySelector('#team-panel-artifacts .list-bar-more-btn') && document.querySelector('#team-panel-artifacts .share-drop-add')`,'team file actions');
 const metrics=await ev(`(()=>{const root=document.getElementById('team-panel-artifacts'),row=root.querySelector('.list-bar-search-row'),add=root.querySelector('.share-drop-add'),search=root.querySelector('input[type=search]');const r=e=>{const b=e.getBoundingClientRect();return{x:b.x,y:b.y,right:b.right}};return{addInToolbar:row.contains(add),search:r(search),noStrip:!root.querySelector('.team-files-strip'),add:r(add),hiddenInTable:!!root.querySelector('.artifact-table > .cols-hidden-bar'),tabGaps:(()=>{const b=[...document.querySelectorAll('#team-tabs > .team-tab')].filter(e=>e.getClientRects().length);return b.slice(1).flatMap((e,i)=>{const a=b[i].getBoundingClientRect(),r=e.getBoundingClientRect();return Math.abs(r.top-a.top)<1?[r.left-a.right]:[]})})(),name:root.querySelector('.ir-head .ir-hcell[data-col=name]')?.getBoundingClientRect().width,tags:Math.max(...[...root.querySelectorAll('.ir-head .ir-hcell:not([data-col=name]):not([data-col=sel])')].map(h=>h.getBoundingClientRect().width))}})()`);
 const dir=process.env.CORAL_LAYOUT_SHOTS;if(dir){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,`${before?'before':'after'}-${width}-${theme}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
 for(const [ok,label] of [[metrics.noStrip,'the folder actions are in More, no strip above the table (mock v4)'],[metrics.tabGaps.length>1&&Math.max(...metrics.tabGaps)-Math.min(...metrics.tabGaps)<1,'team tabs have even gaps'],[metrics.addInToolbar,'Add files is in search toolbar'],[!metrics.hiddenInTable,'no separate table hidden-column band'],[width!==1440||metrics.name>metrics.tags,'filename gets more width than any other column']])if(!ok)failures.push(`${width}/${theme}: ${label}: ${JSON.stringify(metrics)}`);
 }
 assert.deepEqual(failures,[]);
 console.log('PASS team artifact toolbar alignment, hidden-column placement and filename space');
}finally{await client.close()}})().catch(e=>{console.error(e);process.exitCode=1});
