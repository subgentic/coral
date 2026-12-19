// Task #27988: a busy Goals refresh (one goal of 312 changes) searches only where the change can matter. Counts, not time: each lookup that walks the whole 312-goal
// list is counted while four goal revisions come in, so the check does not depend on the box's speed (the inbox_goals_busy suites time the same refresh).
// 1. The review paging buttons are drawn on Needs you and Saved only: Goals is not searched for them.
// 2. keep_place builds its row index once per draw, not once per scroller and per change after it.
// 3. has_flags does not search the whole list for a name the change cannot turn: no search of the list comes back empty.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {coralReady} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const MOCK = `(() => {
 const real=window.fetch.bind(window), goals=Array.from({length:312},(_,i)=>({id:i+1,board_id:'perf-team-'+i%8,title:'Performance goal '+(i+1),outcome:'A useful result for the person',state:'active',driver:'Orchestrator',updated_at:'2026-12-16T10:00:00Z',rollup:{done:1,active:1,blocked:1,queued:1}}));
 window.__goalReads=0;
 window.fetch=async (input,opts)=>{const url=new URL(String(input),location.href);
 if(url.pathname==='/api/goals'){const closed=!!url.searchParams.get('state'),offset=Number(url.searchParams.get('cursor')||0),limit=Math.min(100,Number(url.searchParams.get('limit')||100));
 if(!closed&&offset===0&&window.__busyRev)goals[0].updated_at=new Date(1797415200000+window.__busyRev*1000).toISOString();if(!closed)window.__goalReads++;
 return new Response(JSON.stringify({goals:closed?[]:goals.slice(offset,offset+limit),next_cursor:!closed&&offset+limit<goals.length?String(offset+limit):'',state_counts:{active:312,proposed:0,blocked:0,done:0,dropped:0}}),{status:200,headers:{'Content-Type':'application/json'}});}
 return real(input,opts);};
 localStorage.setItem('coral-goals-flat','0');
 localStorage.setItem('coral-inbox-goals-filters',JSON.stringify({state:'active'}));
})();`;
// Every querySelector/querySelectorAll on the table host or on the 312-goal list, with its selector and whether it found anything.
const COUNT = `(()=>{const host=document.getElementById('group-table-view'),list=document.querySelector('.goal-decision-head').closest('.ir-list');const seen=window.__lookups=[];
 for(const nm of ['querySelector','querySelectorAll']){const f=Element.prototype[nm];Element.prototype[nm]=function(sel){const r=f.call(this,sel);if(this===host||this===list)seen.push({on:this===host?'host':'list',nm,sel:String(sel),found:nm==='querySelector'?!!r:r.length>0});return r;};}
 return !!list&&list.querySelectorAll(':scope .goal-decision-head').length;})()`;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try{
 await Page.enable();await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD+MOCK});
 await Page.navigate({url:BASE+'/inbox/goals'});await Page.loadEventFired();await install();await coralReady(ev);
 const complete=`document.querySelectorAll('#group-table-view .goal-decision-head').length===312&&!document.querySelector('.goal-decision-tracker[aria-busy]')`;
 await waitFor(complete,'312 complete rows',60000);
 // scrolled down the list, as in the busy suites: the place is kept on each draw
 await ev(`(()=>{const r=document.querySelectorAll('.goal-decision-head')[40];let s=r.parentElement;while(s&&!(s.scrollHeight>s.clientHeight&&/auto|scroll/.test(getComputedStyle(s).overflowY)))s=s.parentElement;if(s)s.scrollTop=r.offsetTop;window.__keptRow=r;return !!s&&s.scrollTop>0;})()`)||assert.fail('the list scrolls down from its first row');
 assert.equal(await ev(COUNT),312,'the lookups on the 312-goal list are counted');
 const fed=await ev(`(async()=>{const {state}=await import((window.__coralStatic||'/static/')+'state.js');/* the signatures' reader (review_counts.js) loads shortly after start, from inbox_tab.js */const ready=Date.now()+15000;while(typeof state.onInboxRev!=='function'){if(Date.now()>ready)return 'review_counts.js never loaded';await new Promise(r=>setTimeout(r,20));}state.coralWs={readyState:1,close(){}};/* the goals read is current as of goals and skills both (inbox_sidebar.js), so skills holds still. A revision that lands before the page took its first signatures only says where the lists stand (review_counts.js), as the busy suites' warm-up feed absorbs: revisions come one read apart until four were read and drawn, at most twelve */let drawn=0;for(let i=0;i<12&&drawn<4;i++){const was=window.__goalReads;window.__busyRev=(window.__busyRev||0)+1;state.inboxRev={skills:'still',...state.inboxRev,goals:'busy-'+window.__busyRev};state.onInboxRev();const until=Date.now()+3000;while(Date.now()<until&&!(window.__goalReads>was&&!document.querySelector('.goal-decision-tracker[aria-busy]')))await new Promise(r=>setTimeout(r,20));if(window.__goalReads>was)drawn++;}return drawn===4||'only '+drawn+' of twelve goal revisions were read';})()`);
 assert.equal(fed,true,'four goal revisions are read and drawn');
 await waitFor(complete,'the last goal read drawn',30000);
 await waitFor(`!document.querySelector('.goal-decision-tracker[aria-busy]')`,'the last draw settles',10000);
 await new Promise(r=>setTimeout(r,0)); // the keep_place and has_flags observers run in microtasks after the draw: one task turn lets the last of them finish
 const l=await ev(`window.__lookups`);
 const draws=l.filter(x=>x.on==='host'&&x.sel==='tr[data-key],.ir-row[data-row-key]').length, index=l.filter(x=>x.on==='host'&&x.sel==='tr[data-key],.ir-row[data-row-key],[data-place-key]').length;
 const paging=l.filter(x=>x.sel==='[data-review-more]'), empty=l.filter(x=>x.on==='list'&&!x.found);
 console.log('LOOKUPS '+JSON.stringify({draws,index,paging:paging.length,empty:empty.map(x=>x.sel)}));
 assert.ok(draws>=2,`the goal reads draw the table (reads that land together draw once) (${draws} draws)`);
 assert.ok(await ev(`window.__keptRow.isConnected`),'the unchanged goals keep their rows');
 assert.equal(paging.length,0,'Goals is not searched for the review paging buttons, which only Needs you and Saved draw');
 assert.ok(index<=draws,`keep_place indexes the rows once per draw, not per scroller and per change after it (${index} indexes for ${draws} draws)`);
 assert.deepEqual(empty.map(x=>x.sel),[],'has_flags does not search the whole goal list for a name the change could not turn (each search listed found nothing)');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
