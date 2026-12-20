// Task #28162: a busy Goals refresh (one goal of 312 changes, the list scrolled down) notes the place it keeps from the rows near the view, not from every row of the list.
// Counts, not time: each rect read of a list row (getBoundingClientRect, getClientRects) is counted while four goal revisions come in, and each draw's capture is counted by
// its query of the rows. The row being read stays where it was on screen.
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
const COUNT = `(()=>{const host=document.getElementById('group-table-view'),row=e=>e.matches?.('tr[data-key],.ir-row[data-row-key]');const c=window.__rects={reads:0,draws:0,on:false};
 for(const nm of ['getBoundingClientRect','getClientRects']){const f=Element.prototype[nm];Element.prototype[nm]=function(){if(c.on&&row(this))c.reads++;return f.call(this);};}
 const q=Element.prototype.querySelectorAll;Element.prototype.querySelectorAll=function(sel){if(c.on&&this===host&&sel==='tr[data-key],.ir-row[data-row-key]')c.draws++;return q.call(this,sel);};return true;})()`;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try{
 await Page.enable();await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD+MOCK});
 await Page.navigate({url:BASE+'/inbox/goals'});await Page.loadEventFired();await install();await coralReady(ev);
 const complete=`document.querySelectorAll('#group-table-view .goal-decision-head').length===312&&!document.querySelector('.goal-decision-tracker[aria-busy]')`;
 await waitFor(complete,'312 complete rows',60000);
 await ev(`(()=>{const r=document.querySelectorAll('.goal-decision-head')[40];let s=r.parentElement;while(s&&!(s.scrollHeight>s.clientHeight&&/auto|scroll/.test(getComputedStyle(s).overflowY)))s=s.parentElement;if(s)s.scrollTop=r.offsetTop;window.__keptRow=r;window.__keptTop=r.getBoundingClientRect().top;return !!s&&s.scrollTop>0;})()`)||assert.fail('the list scrolls down from its first row');
 assert.equal(await ev(COUNT),true,'the rect reads of the list rows are counted');
 const fed=await ev(`(async()=>{const {state}=await import((window.__coralStatic||'/static/')+'state.js');const ready=Date.now()+15000;while(typeof state.onInboxRev!=='function'){if(Date.now()>ready)return 'review_counts.js never loaded';await new Promise(r=>setTimeout(r,20));}state.coralWs={readyState:1,close(){}};/* as inbox_goals_refresh_lookups: revisions one read apart until four were read and drawn, at most twelve; the first may only set the baseline */let drawn=0;window.__rects.on=true;for(let i=0;i<12&&drawn<4;i++){const was=window.__goalReads;window.__busyRev=(window.__busyRev||0)+1;state.inboxRev={skills:'still',...state.inboxRev,goals:'busy-'+window.__busyRev};state.onInboxRev();const until=Date.now()+3000;while(Date.now()<until&&!(window.__goalReads>was&&!document.querySelector('.goal-decision-tracker[aria-busy]')))await new Promise(r=>setTimeout(r,20));if(window.__goalReads>was)drawn++;}return drawn===4||'only '+drawn+' of twelve goal revisions were read';})()`);
 assert.equal(fed,true,'four goal revisions are read and drawn');
 await waitFor(complete,'the last goal read drawn',30000);
 await new Promise(r=>setTimeout(r,0)); // the keep_place observers after the draw run in microtasks: one task turn lets the last of them finish
 const c=await ev(`(()=>{window.__rects.on=false;return window.__rects;})()`);
 const moved=await ev(`window.__keptRow.isConnected?Math.abs(window.__keptRow.getBoundingClientRect().top-window.__keptTop):'gone'`);
 console.log('RECTS '+JSON.stringify({...c,perDraw:c.draws?Math.round(c.reads/c.draws):null,moved}));
 assert.ok(c.draws>=2,`the goal reads draw the table and note its place (${c.draws} captures)`);
 assert.equal(moved,0,'the row being read stays where it was on screen');
 assert.ok(c.reads<=c.draws*60,`each draw reads the rects of the rows near the view, not of all 312 goals (${c.reads} row rect reads for ${c.draws} captures)`);
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
