// #24906: goal task children use shared Compact; files keep Normal layout; task stage is conveyed only by its chip.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');
const BASE = require('./test_base').BASE;
const { TOUCH_AREA } = require('./helpers/touch_area');
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const problems = [], shot = sceneShots(Page);
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  for (const width of [1280,390]) for (const theme of ['light','dark']) {
   await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width===390 });
   await Emulation.setTouchEmulationEnabled({ enabled: width===390 });
   await Page.navigate({ url: BASE+'/' }); await Page.loadEventFired(); await install(); await coralReady(ev,'startup','liveList','settings');
   await ev(`(async()=>{
    document.documentElement.dataset.theme=${JSON.stringify(theme)};
    document.documentElement.dataset.rowSize='normal';
    localStorage.setItem('coral-inbox-needs-show-tasks','true'); localStorage.setItem('coral-inbox-group-mode','goal'); localStorage.removeItem('coral-goals-flat'); localStorage.removeItem('coral-inbox-goals-filters');
    const at=new Date().toISOString(), original=window.fetch;
    window.fetch=(u,o)=>{ const p=new URL(String(u),location.href).pathname;
     const json=x=>Promise.resolve(new Response(JSON.stringify(x),{status:200,headers:{'Content-Type':'application/json'}}));
     if(p==='/api/goals')return json({goals:[{id:906,board_id:'compact-review',title:'Ship the compact Inbox',state:'active',driver:'Orchestrator',updated_at:at,rollup:{active:1,blocked:1,queued:1},done_when:'Tasks and their files are easy to scan.'}]});
     if(p==='/api/board/compact-review/tasks'||p==='/api/board/tasks')return json({tasks:['in_progress','review_pending','blocked'].map((status,i)=>({id:9061+i,goal_id:906,board_id:'compact-review',title:['Build the landing page','Review the blog draft','Connect the last check'][i],status,assigned_to:'Frontend Dev',updated_at:at}))});
     if(p==='/api/board/compact-review/artifacts')return json({artifacts:[{id:1,file_id:'compact-draft',digest:'a'.repeat(64),name:'blog-draft.html',filename:'blog-draft.html',media_type:'text/html',task_id:9061,goal_id:906,tags:['for review'],review_question:'Does this compact task and artifact layout make the Inbox easier to scan at desktop and phone widths?',uploaded_by:'Frontend Dev',created_at:at}]});
     if(p==='/api/operator-asks')return json([0,1,2].map(i=>({id:9061+i,kind:'ask',board:'compact-review',asker:'Frontend Dev',text:'Please review this task before it lands.',at,goal_id:906,goal_title:'Ship the compact Inbox',task_id:9061+i,task_title:['Build the landing page','Review the blog draft','Connect the last check'][i],buttons:[]})));
     if(p==='/api/team-artifacts')return json(window.__reviewFixturePage(String(u),location.href,{}));
     return original(u,o);
    };
    window.switchNavTab('hub-inbox');
    await import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs'));
    return true;
   })()`);
   await waitFor(`document.querySelectorAll('#group-table-view .nl-task').length===3 && !!document.querySelector('#group-table-view .nl-task .ir-status .chip')`, 'three Needs you tasks and their stage chips',15000);
   await shot(`goal-compact-${width}-${theme}`);
   const rows=await ev(`(()=>{
    const root=document.querySelector('#group-table-view');
    return [...root.querySelectorAll('.nl-task,.nl-row')].map(r=>{
     const control=r.cloneNode(true); control.classList.remove('ir-force-compact'); delete control.dataset.laid; r.after(control); // data-laid: the row was drawn and may be skipped while out of view (task #27563); the control is measured drawn in full, as a new row is
     const size=document.documentElement.dataset.rowSize; document.documentElement.dataset.rowSize=r.dataset.irKind==='task'?'compact':'normal';
     const compactHeight=control.getBoundingClientRect().height; control.remove(); document.documentElement.dataset.rowSize=size;
     const name=r.querySelector('.ir-mode-namecell')||r.querySelector('.ir-name'); const kind=r.querySelector('.ir-kind'); const extra=[...r.querySelectorAll('.ir-id,.ir-agent,.ir-team')].filter(n=>n.getClientRects().length&&getComputedStyle(n).display!=='none').length; const gap=name&&kind?name.getBoundingClientRect().left-kind.getBoundingClientRect().right:null;
     const box=r.getBoundingClientRect(), status=r.querySelector('.ir-status'), title=r.querySelector('.ir-title'), icon=r.querySelector('.ir-kind-task > svg'), symbol=r.querySelector('.ir-kind-task'), quote=r.querySelector('.ir-quote'), agent=r.querySelector('.ir-agent'), more=r.querySelector('.ir-more');
     return {extra,gap,clipped:!!status&&[...status.querySelectorAll('.chip')].some(c=>c.scrollWidth>c.clientWidth+1),check:!!r.querySelector('input[type=checkbox]'),symbol:symbol&&getComputedStyle(symbol,'::after').content!== 'none'?getComputedStyle(symbol,'::after').maskImage:null,kind:r.dataset.irKind,h:box.height,compactHeight,stage:!!icon&&getComputedStyle(icon).display!=='none'&&getComputedStyle(icon).visibility!=='hidden',status:!!status&&status.getClientRects().length>0,title:title?.getBoundingClientRect().toJSON(),quote:quote?{title:quote.title,nameWhite:getComputedStyle(r.querySelector('.ir-mode-title')).whiteSpace,right:quote.getBoundingClientRect().right,white:getComputedStyle(quote).whiteSpace,overflow:getComputedStyle(quote).textOverflow}:null,more:more?.getBoundingClientRect().toJSON(),moreTouch:more?(${TOUCH_AREA})(more):null,right:box.right,agent:agent?.getBoundingClientRect().toJSON(),file:!!r.querySelector('.ir-kind-item svg')};
    });
   })()`);
   console.log(width,theme,JSON.stringify(rows));
   for(const r of rows){
    if(r.h<32||Math.abs(r.h-r.compactHeight)>1)problems.push(`${width}/${theme} ${r.kind}: child height ${r.h} must match its shared row mode ${r.compactHeight}`);
    if(width===390&&r.more&&(r.more.right>r.right+1||r.moreTouch.w<32||r.moreTouch.h<32))problems.push(`${width}/${theme}: More stays inside the row with a 32px target`); // the target is the touch area: on the phone (mock c504dec0, task #26221) the ⋯ is a 28 px box with a 44 px ::after
    if(r.kind==='task'&&r.clipped)problems.push(`${width}/${theme}: task status is clipped`);
    if(r.kind==='task'&&r.extra)problems.push(`${width}/${theme}: task header has extra fields`);
    if(r.kind==='task'&&(r.gap<0||r.gap>12))problems.push(`${width}/${theme}: icon/title gap ${r.gap} exceeds 12px`);
    if(r.kind==='task'&&!r.status)problems.push(`${width}/${theme}: status chip stays visible`);
    if(r.kind==='task'&&r.check)problems.push(`${width}/${theme}: task grouping header has no checkbox`);
    if(r.kind==='task'&&(!r.symbol||r.stage))problems.push(`${width}/${theme}: redundant task stage icon`);
    if(r.kind==='item'&&r.quote?.title)problems.push(`${width}/${theme}: file keeps its original icon and question markup`);
   }
   if(new Set(rows.filter(r=>r.kind==='task').map(r=>r.symbol)).size!==1)problems.push(`${width}/${theme}: same task icon for every stage`);
   if(await ev('document.documentElement.scrollWidth>innerWidth+1'))problems.push(`${width}/${theme}: horizontal overflow`);
  }
 } finally { await client.close(); }
 assert.deepEqual(problems,[],'compact goal children');
 console.log('PASS compact goal task rows and unchanged file rows, stage chips only, 1280/390 light/dark');
})().catch(e=>{console.error(e);process.exitCode=1;});
