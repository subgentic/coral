// #27073: 224 goals, bounded pages, and one shared attention read per load.
// #27544: desktop only; phone has its own suite to stay under the CI 180 s limit.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {coralReady,framesJs} = require('./helpers/wait');
const {loopMs,scaledBudget,startSampling,stopSampling,busyVerdict} = require('./helpers/box_slowdown');
const BASE = require('./test_base').BASE;
const MOCK = `(() => {
 const real=window.fetch.bind(window), goals=Array.from({length:312},(_,i)=>({id:i+1,board_id:'perf-team-'+i%8,title:'Performance goal '+(i+1),outcome:'A useful result for the person',state:'active',driver:'Orchestrator',updated_at:'2026-12-16T10:00:00Z',rollup:{done:1,active:1,blocked:1,queued:1}}));
 window.__goalPerf={requests:[],long:[],lastData:0}; new PerformanceObserver(list=>window.__goalPerf.long.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration})))).observe({type:'longtask',buffered:true});
 window.fetch=async (input,opts)=>{const url=new URL(String(input),location.href),p=window.__goalPerf;
 if(url.pathname==='/api/goals'){const start=performance.now(),closed=!!url.searchParams.get('state'),offset=Number(url.searchParams.get('cursor')||0),limit=Math.min(100,Number(url.searchParams.get('limit')||100));
 await new Promise(r=>setTimeout(r,80)); /* sleep-ok: server stand-in has the measurement's 80 ms latency */
 if(!closed&&offset===0&&window.__busyRev)goals[0].updated_at=new Date(1797415200000+window.__busyRev*1000).toISOString();p.requests.push({path:url.pathname,closed,start,end:performance.now()});p.lastData=performance.now();
 return new Response(JSON.stringify({goals:closed?[]:goals.slice(offset,offset+limit),next_cursor:!closed&&offset+limit<goals.length?String(offset+limit):'',state_counts:{active:312,proposed:0,blocked:0,done:0,dropped:0}}),{status:200,headers:{'Content-Type':'application/json'}});}
 if(url.pathname==='/api/operator-asks'||url.pathname==='/api/team-artifacts'&&url.searchParams.get('waiting')==='1')p.requests.push({path:url.pathname,query:url.search,start:performance.now()});
 return real(input,opts);};
 localStorage.setItem('coral-goals-flat','0');
 localStorage.setItem('coral-inbox-goals-filters',JSON.stringify({state:'active'}));
})();`;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const measurements=[];
 try{
 await Page.enable();await client.Network.enable();await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD+MOCK});await Emulation.setCPUThrottlingRate({rate:4});
 await client.Network.emulateNetworkConditions({offline:false,latency:80,downloadThroughput:-1,uploadThroughput:-1});
 for(const width of [1280]) {
 await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
 await Page.navigate({url:BASE+'/inbox/goals'});await Page.loadEventFired();await install();await coralReady(ev);
 await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-head').length===312&&!document.querySelector('.goal-decision-tracker[aria-busy]')`,'312 complete rows',60000);
 await ev(`(()=>{const r=document.querySelectorAll('.goal-decision-head')[40];let s=r.parentElement;while(s&&!(s.scrollHeight>s.clientHeight&&/auto|scroll/.test(getComputedStyle(s).overflowY)))s=s.parentElement;if(s)s.scrollTop=r.offsetTop;window.__busyScroll=s;window.__busyKeptRow=r;return true;})()`);
 assert.ok(await ev(`window.__busyScroll?.scrollTop>0`),'the busy list is scrolled up from its first row');
 await ev(`window.__busyFolder=document.querySelector('#inbox-nav-list .view-list-item[data-key="goals"]');!!window.__busyFolder`)||assert.fail('the Goals folder button is drawn');
 // a warm-up feed the budget does not count: a shard's first run lands in the startup burst of every shard's Coral and Chrome (373 to 508 ms on frontier's 8-shard stress, task #27652)
 const feed=n=>ev(`(async()=>{const {state}=await import((window.__coralStatic||'/static/')+'state.js');state.coralWs={readyState:1,close(){}};for(let i=0;i<${n};i++){window.__busyRev=(window.__busyRev||0)+1;state.inboxRev={...state.inboxRev,goals:'busy-'+window.__busyRev};state.onInboxRev();await new Promise(r=>setTimeout(r,1250));/* sleep-ok: sustained busy feed, a goal revision every 1.25 s (four for the warm-up, twenty measured) */}return true;})()`);
 await feed(4);
 await waitFor(`document.querySelectorAll('.goal-decision-head').length===312&&!document.querySelector('.goal-decision-tracker[aria-busy]')`,'warm-up refresh completes',30000);
 for(let run=1;run<=3;run++) {
 const loopBefore=await loopMs(ev); // the box's slowdown before and after the run, outside its window (task #27652)
 const begin=await ev(`performance.now()`), requests=await ev(`window.__goalPerf.requests.length`);
 await startSampling(ev);await feed(20);
 await waitFor(`document.querySelectorAll('.goal-decision-head').length===312&&!document.querySelector('.goal-decision-tracker[aria-busy]')`,'busy refresh completes',30000);
 const during=await stopSampling(ev); // the box while the run ran, a sample every 250 ms (task #27979)
 const data=await ev(`(()=>{const p=window.__goalPerf;return {long:p.long.filter(t=>t.start>=${begin}),reads:p.requests.slice(${requests}).filter(r=>r.path==='/api/goals').length,rows:document.querySelectorAll('.goal-decision-head').length};})()`);
 assert.ok(await ev(`window.__busyKeptRow.isConnected`),'an unchanged goal keeps its row during busy updates');
 assert.ok(await ev(`window.__busyFolder.isConnected`),'the folder list with the same folders and counts is not built again on each goals read (task #27652)');
 assert.ok(data.reads>=4,'busy feed causes repeated paginated goals reads');
 const box=scaledBudget(200,Math.max((loopBefore+await loopMs(ev))/2,during));
 measurements.push({width,run,maxTask:Math.max(0,...data.long.map(t=>t.duration)),budget:box.budget,box,...data});
 console.log('BUSY_SAMPLE '+JSON.stringify({width,run,maxTask:measurements.at(-1).maxTask,reads:data.reads,rows:data.rows,box}));
 }
 }
 console.log('BUSY '+JSON.stringify(measurements));
 const verdict=busyVerdict(measurements); // the median run, and no run over twice its budget: one run's task stretched by a box burst is not the page (task #27979)
 assert.ok(verdict.ok,`Goals rendering never blocks over 200ms in the median run (scaled by the box's measured slowdown, 1x to 2x), and no run over twice its budget: ${JSON.stringify({median:verdict.median,runs:measurements.map(r=>({maxTask:r.maxTask,budget:r.budget,box:r.box}))})}`);
 }finally{await Emulation.setCPUThrottlingRate({rate:1});await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
