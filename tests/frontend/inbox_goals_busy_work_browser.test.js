// Task #28161: a busy Goals read (one goal of 312 changes) does work in proportion to what changed, not to the whole list. Counts, not time, so the check does not depend on the box's speed
// (the inbox_goals_busy suites time the same refresh). While four goal revisions come in, each read and its draw:
// 1. serializes no goal to compare it: an unchanged goal is told apart field by field, and its card is left as it is;
// 2. parses dates for the goals that changed only, not on every comparison of the sort or for every goal on each read.
// The drawn list is unchanged: the newest goal first, then the rest in the order the server sent them.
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
// Every JSON.stringify of a goal (or of a list led by one, as a card's signature) and every Date.parse, from the first busy revision on.
const COUNT = `(()=>{const goal=o=>!!o&&typeof o==='object'&&!Array.isArray(o)&&'board_id' in o&&'rollup' in o;const c=window.__work={serial:0,parse:0,on:false};
 const s=JSON.stringify;JSON.stringify=function(v,...a){if(c.on&&(goal(v)||Array.isArray(v)&&goal(v[0])))c.serial++;return s.call(this,v,...a);};
 const p=Date.parse;Date.parse=function(x){if(c.on)c.parse++;return p.call(this,x);};return true;})()`;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try{
 await Page.enable();await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD+MOCK});
 await Page.navigate({url:BASE+'/inbox/goals'});await Page.loadEventFired();await install();await coralReady(ev);
 const complete=`document.querySelectorAll('#group-table-view .goal-decision-head').length===312&&!document.querySelector('.goal-decision-tracker[aria-busy]')`;
 await waitFor(complete,'312 complete rows',60000);
 await ev(`(()=>{const r=document.querySelectorAll('.goal-decision-head')[40];let s=r.parentElement;while(s&&!(s.scrollHeight>s.clientHeight&&/auto|scroll/.test(getComputedStyle(s).overflowY)))s=s.parentElement;if(s)s.scrollTop=r.offsetTop;window.__keptRow=r;return !!s&&s.scrollTop>0;})()`)||assert.fail('the list scrolls down from its first row');
 assert.equal(await ev(COUNT),true,'the work of each goal read is counted');
 const fed=await ev(`(async()=>{const {state}=await import((window.__coralStatic||'/static/')+'state.js');const ready=Date.now()+15000;while(typeof state.onInboxRev!=='function'){if(Date.now()>ready)return 'review_counts.js never loaded';await new Promise(r=>setTimeout(r,20));}state.coralWs={readyState:1,close(){}};/* as inbox_goals_refresh_lookups: revisions one read apart until four were read and drawn, at most twelve; the first may only set the baseline */let drawn=0;window.__work.on=true;for(let i=0;i<12&&drawn<4;i++){const was=window.__goalReads;window.__busyRev=(window.__busyRev||0)+1;state.inboxRev={skills:'still',...state.inboxRev,goals:'busy-'+window.__busyRev};state.onInboxRev();const until=Date.now()+3000;while(Date.now()<until&&!(window.__goalReads>was&&!document.querySelector('.goal-decision-tracker[aria-busy]')))await new Promise(r=>setTimeout(r,20));if(window.__goalReads>was)drawn++;}return drawn===4||'only '+drawn+' of twelve goal revisions were read';})()`);
 assert.equal(fed,true,'four goal revisions are read and drawn');
 await waitFor(complete,'the last goal read drawn',30000);
 await new Promise(r=>setTimeout(r,0)); // the observers after the draw run in microtasks: one task turn lets the last of them finish
 const w=await ev(`(()=>{window.__work.on=false;return window.__work;})()`);
 const order=await ev(`[...document.querySelectorAll('#group-table-view .goal-decision-head')].map(h=>Number(h.dataset.goalId))`);
 console.log('WORK '+JSON.stringify({serial:w.serial,parse:w.parse,first:order.slice(0,4)}));
 assert.deepEqual(order,[1,...Array.from({length:311},(_,i)=>i+2)],'the newest goal is first, the others in the order the server sent them');
 assert.ok(await ev(`window.__keptRow.isConnected`),'the unchanged goals keep their rows');
 assert.ok(w.serial<=8,`four reads serialize no goal to compare it, so not 312 a read (${w.serial} goal serializations)`);
 assert.ok(w.parse<=4*40,`four reads parse dates for what changed, not 312 or more a read (${w.parse} Date.parse calls)`);
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
