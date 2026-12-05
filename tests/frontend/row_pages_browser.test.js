// #24207: production list pages retain their row DOM while the global arrangement changes.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs}=require('./helpers/wait');
const {BASE}=require('./test_base');
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const shot=require('./helpers/scene_shots')(Page,'row-pages');try{
 await Page.enable();await client.Runtime.enable();client.on('Runtime.exceptionThrown',e=>console.error('BROWSER ERROR',e.exceptionDetails.exception?.description||e.exceptionDetails.text));await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 for(const width of [1280,390])for(const theme of ['dark','light']){
  await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  await ev(`(()=>{localStorage.removeItem('coral-goals-column-sort');localStorage.removeItem('coral-artifact-table-sort');localStorage.removeItem('coral-team-artifacts-filters:@inbox');const real=window.fetch,at=n=>new Date(Date.now()-n*60000).toISOString(),team='rows-fixture';const goals=[{id:364,title:'Inbox rows open and actions answer at once',done_when:'Every Inbox row opens in place and each action answers in under 100 ms',driver:'Orchestrator',rollup:{done:47,active:8},state:'active',board_id:team,created_at:at(1440),updated_at:at(1)},{id:345,title:'v2.1.23 new-UI release fixes (rc7 onward)',done_when:'Every fix from the rc7 walk is in a tagged release',driver:'Orchestrator',rollup:{done:930,active:2},state:'active',board_id:team,created_at:at(7200),updated_at:at(4)}];const files=[['needs-you-color.html','text/html','approved'],['test-spread-design-note.md','text/markdown','for review'],['review-toolbar-order.html','text/html','approved'],['promo-film-cut-7.mp4','video/mp4','changes requested'],['pricing-page-v2.html','text/html','denied']].map(([name,media_type,tag],i)=>({id:String(i+1).padStart(64,'0'),uri:'coral://artifacts/'+String(i+1).padStart(64,'0'),name,media_type,tags:tag==='changes requested'?['for review',tag]:[tag],size:1200,version:i+1,task_id:24166-i*5,review_question:'Is this the right amount of color?',created_at:at(60+i*60),updated_at:at(60+i*60),board_id:team,team,produced_by:'UI Designer',uploaded_by:'UI/UX',uploader:'UI/UX',goal_id:i===1?345:364,source:'task',available:true}));const json=x=>Promise.resolve(Response.json(x));window.fetch=(u,o)=>{const p=new URL(String(u),location.href).pathname;if(p==='/api/system/artifact-store/kept')return json({kept:[]});if(p==='/api/goals')return json({goals});if(p==='/api/operator-asks')return json(new URL(String(u),location.href).searchParams.get('state')==='answered'?{asks:[]}:[]);if(p==='/api/team-artifacts'){(window.__artifactURLs||=[]).push(String(u));window.__artifactSort=new URL(String(u),location.href).searchParams.get('sort');(window.__artifactSorts||=[]).push(window.__artifactSort);return json(window.__reviewFixturePage(u,location.href,{[team]:files}));}if(p==='/api/board/'+team+'/artifacts')return json({artifacts:files.filter(f=>!new URL(String(u),location.href).searchParams.has('goal')||f.goal_id===Number(new URL(String(u),location.href).searchParams.get('goal'))),has_more:false});if(p.startsWith('/api/board/'+team+'/'))return json({tasks:[],artifacts:[],has_more:false});return real(u,o);};document.documentElement.dataset.theme='${theme}';delete document.documentElement.dataset.rowSize;return true;})()`);
  await ev(`window.switchNavTab('hub-inbox');true`);
  for(const page of ['goals','artifacts']){
   await client.Input.dispatchMouseEvent({type:'mouseMoved',x:1,y:1});
   await ev(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('${page}')).then(()=>true)`);
   await waitFor(`document.querySelectorAll('#group-table-view ${page==='goals'?'.goal-decision-head':'.ia-table .ir-row[data-key]'}').length===${page==='goals'?2:5}`,page+' rows');
   if(page==='goals'){await waitFor(`!!document.querySelector('#group-table-view .inbox-fold-all:not([hidden])')`,'the Inbox Collapse all (task #24045)');await ev(`(()=>{const b=document.querySelector('#group-table-view .inbox-fold-all');if(/^Collapse/.test(b.getAttribute('aria-label')||''))b.click();return true;})()`);} // the one Collapse all / Expand all beside Filters replaced the Goals fold button (task #24045)
   await ev(framesJs(3));
   // Artifacts keeps mock v4's table, headers and status words in both modes (task #24396, the Orchestrator's call: the Operator left #24207 out of v2.1.29 for breaking it); only Goals is on the shared mode grid.
   if(!process.env.CORAL_ROWS_BEFORE&&(page==='goals'||width===1280))assert.ok(await ev(page==='goals'?`!!document.querySelector('#group-table-view .ir-modes')`:`!!document.querySelector('#group-table-view .ia-table.ir-table .ir-head [data-col=size]')`),page+(page==='goals'?' uses shared modes':' keeps mock v4 headers'));
   for(const mode of ['normal','compact']){
    await ev(`document.documentElement.dataset.rowSize='${mode}';window.dispatchEvent(new CustomEvent('coral:row-size',{detail:{size:'${mode}'}}))`);await ev(framesJs(3));
    const data=await ev(`(()=>{const row=document.querySelector('#group-table-view ${page==='goals'?'.goal-decision-head':'.ia-table .ir-row[data-key]'}');window.__modeRow ||= row;return {same:window.__modeRow===row,height:row.getBoundingClientRect().height,over:document.documentElement.scrollWidth-innerWidth};})()`);
    assert.ok(data.same,page+' preserves row DOM');assert.ok(data.over<=1,page+' viewport fits');
    if(!process.env.CORAL_ROWS_BEFORE&&width===1280){if(page==='artifacts'){globalThis.__h ||= {};globalThis.__h[mode]=data.height;const line=await ev(`(()=>{const l=document.querySelector('#group-table-view .ia-table .ir-row[data-key] .ia-normal-line');return !!l&&l.getClientRects().length>0;})()`);assert.equal(line,mode==='normal',page+' '+mode+': the second line (version, task) shows only in Normal');if(mode==='compact')assert.ok(data.height>=38&&data.height<48&&globalThis.__h.normal>=data.height+14&&globalThis.__h.normal<=76,page+' row heights (Normal about 70 px, the Rows mock; task #24396 QA): '+JSON.stringify(globalThis.__h));}else assert.ok(mode==='normal'?data.height>=68:data.height>=38&&data.height<48,page+' '+mode+' row height: '+data.height);}
    if(width===1280){const p=await ev(`(()=>{const r=[...document.querySelectorAll('#group-table-view ${page==='goals'?'.goal-decision-head':'.ia-table .ir-row[data-key]'}')][1].getBoundingClientRect();return{x:r.left+150,y:r.top+10};})()`);await client.Input.dispatchMouseEvent({type:'mouseMoved',...p});await ev(framesJs(2));}
    if(!process.env.CORAL_ROWS_BEFORE&&width===1280)assert.ok(await ev(`[...document.querySelectorAll('#group-table-view .ir-row.ir-mode-row')].every(r=>{const a=r.querySelector('.ir-actions');if(!a||!a.getClientRects().length||getComputedStyle(a).visibility==='hidden')return true;const x=a.getBoundingClientRect(),b=r.getBoundingClientRect();return x.top>=b.top-1&&x.bottom<=b.bottom+1;})`),page+' actions fit their own row');
    if(!process.env.CORAL_ROWS_BEFORE&&width===1280&&page==='artifacts')assert.deepEqual(await ev(`(()=>{const r=[...document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]')][1],a=r.querySelector('.ir-actions'),x=a&&a.getClientRects().length&&getComputedStyle(a).visibility!=='hidden'?a.getBoundingClientRect():null;if(!x)return[];return[...r.querySelectorAll('.ir-status,.ir-time')].filter(e=>getComputedStyle(e).visibility!=='hidden'&&(e.textContent||'').trim()).filter(e=>{const b=e.getBoundingClientRect();return Math.min(b.right,x.right)-Math.max(b.left,x.left)>1&&Math.min(b.bottom,x.bottom)-Math.max(b.top,x.top)>1;}).map(e=>e.className+': '+e.textContent.trim());})()`),[],page+' '+mode+': the hover buttons cover no status or time (task #24396 QA)');
    await shot(page+'-'+width+'-'+theme+'-'+mode);
   }
   if(!process.env.CORAL_ROWS_BEFORE&&width===1280){
    if(page==='goals'){
     await ev(`document.querySelector('#group-table-view [data-ir-ctl="sort:name"]').click();document.querySelector('#group-table-view [data-ir-ctl="sort:name"]').click();true`);await ev(framesJs(2));
     assert.equal(await ev(`document.querySelector('#group-table-view .goal-decision-head').dataset.goalId`),'345','Goals header sorts without rebuilding rows');
     await ev(`document.querySelector('#group-table-view [data-ir-ctl="sort:name"]').click();true`);
     assert.equal(await ev(`document.querySelector('#group-table-view .goal-decision-head').dataset.goalId`),'364','reversing an already sorted list uses its current slots');
     await ev(`document.querySelector('#group-table-view [data-ir-ctl="sort:name"]').click();true`);
     assert.equal(await ev(`document.querySelector('#group-table-view .goal-decision-head').dataset.goalId`),'345');
     assert.ok(await ev(`window.__modeRow.isConnected`),'sorted goal keeps its row node');
    }else{
     await ev(`window.__selectedBox=document.querySelector('#group-table-view .ia-table .ir-row[data-key] [data-ir-ctl=select]');window.__selectedBox.click();document.documentElement.dataset.rowSize='normal';true`);await ev(framesJs(2));
     assert.ok(await ev(`window.__selectedBox.isConnected&&window.__selectedBox.checked`),'artifact selection survives mode change');
     await ev(`document.documentElement.dataset.rowSize='compact';window.__artifactSorts=[];document.querySelector('#group-table-view [data-ir-ctl="sort:name"]').click();true`);
     await waitFor(`window.__artifactSorts?.includes('name')`,'artifact header keeps the server sort contract');
     await ev(`[...document.querySelectorAll('#group-table-view .artifact-table-controls button')].find(b=>/^Group by:/.test(b.textContent)).click();true`);
     await waitFor(`document.querySelectorAll('#group-table-view .artifact-goal-head').length===2`,'artifact goal groups remain available');
     await ev(`window.__groupHead=document.querySelector('#group-table-view .artifact-goal-head');window.__groupHead.querySelector('[data-ir-ctl=fold]').click();true`);
     assert.equal(await ev(`document.querySelector('#group-table-view .artifact-goal-head [data-ir-ctl=fold]').getAttribute('aria-expanded')`),'false','artifact group disclosure updates accessibility state');
    }
   }
   await ev(`delete window.__modeRow`);
  }
 }
 console.log('PASS production Goals and Artifacts: shared mode geometry, same rows, phone fit, dark/light');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exit(1);});
