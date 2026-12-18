// #27073: 224 goals, bounded pages, and one shared attention read per load.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {coralReady,framesJs} = require('./helpers/wait');
const {loopMs,scaledBudget} = require('./helpers/box_slowdown');
const BASE = require('./test_base').BASE;
const MOCK = `(() => {
 const real=window.fetch.bind(window), goals=Array.from({length:224},(_,i)=>({id:i+1,board_id:'perf-team-'+i%8,title:'Performance goal '+(i+1),outcome:'A useful result for the person',state:'active',driver:'Orchestrator',updated_at:'2026-12-16T10:00:00Z',rollup:{done:1,active:1,blocked:1,queued:1}}));
 window.__goalPerf={requests:[],long:[],lastData:0}; new PerformanceObserver(list=>window.__goalPerf.long.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration})))).observe({type:'longtask',buffered:true});
 window.fetch=async (input,opts)=>{const url=new URL(String(input),location.href),p=window.__goalPerf;
 if(url.pathname==='/api/goals'){const start=performance.now(),closed=!!url.searchParams.get('state'),offset=Number(url.searchParams.get('cursor')||0),limit=Math.min(100,Number(url.searchParams.get('limit')||100));
 await new Promise(r=>setTimeout(r,80)); /* sleep-ok: server stand-in has the measurement's 80 ms latency */
 p.requests.push({path:url.pathname,closed,start,end:performance.now()});p.lastData=performance.now();
 return new Response(JSON.stringify({goals:closed?[]:goals.slice(offset,offset+limit),next_cursor:!closed&&offset+limit<goals.length?String(offset+limit):'',state_counts:{active:224,proposed:0,blocked:0,done:0,dropped:0}}),{status:200,headers:{'Content-Type':'application/json'}});}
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
 for(let i=0;i<5;i++)for(const mode of ['cold','warm']){
 if(mode==='cold')await client.Network.clearBrowserCache();
 const start=Date.now();await Page.navigate({url:BASE+'/inbox/goals'});await Page.loadEventFired();await install();await coralReady(ev);
 await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-head').length===224`,'all 224 goal rows',30000,`({rows:document.querySelectorAll('.goal-decision-head').length,trackers:[...document.querySelectorAll('.goal-decision-tracker')].map(r=>({busy:r.getAttribute('aria-busy'),rows:r.querySelectorAll('.goal-decision-head').length})),requests:window.__goalPerf.requests})`);
 await ev(framesJs(3));
 const data=await ev(`(()=>{const p=window.__goalPerf,goals=p.requests.filter(r=>r.path==='/api/goals'),begin=Math.min(...goals.map(r=>r.end));return {long:p.long.filter(t=>t.start>=begin),goals,asks:p.requests.filter(r=>r.path==='/api/operator-asks').length,counts:p.requests.filter(r=>r.path==='/api/team-artifacts').length,nodes:document.querySelector('#group-table-view').querySelectorAll('*').length};})()`);
 const box=scaledBudget(200,await loopMs(ev)); // the box's slowdown right after the load, outside its window (task #27652)
 measurements.push({mode,run:i+1,content:Date.now()-start,maxTask:Math.max(0,...data.long.map(t=>t.duration)),budget:box.budget,box,...data});
 }
 console.log('MEASURE '+JSON.stringify(measurements));
 const median=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)];
 for(const mode of ['cold','warm']){const rows=measurements.filter(r=>r.mode===mode);console.log('MEDIAN '+mode+' '+JSON.stringify({content:median(rows.map(r=>r.content)),maxTask:median(rows.map(r=>r.maxTask)),asks:median(rows.map(r=>r.asks)),counts:median(rows.map(r=>r.counts))}));}
 assert.ok(measurements.filter(r=>!(r.run===1&&r.mode==='cold')).every(r=>r.maxTask<=r.budget), /* the first cold load is a warm-up the budget does not count: it lands in the startup burst of every shard (422 ms on frontier's 8-shard stress, task #27652) */`Goals rendering never blocks over 200ms, scaled by the box's measured slowdown (1x to 2x): ${JSON.stringify(measurements.map(r=>({maxTask:r.maxTask,budget:r.budget,factor:r.box.factor})))}`);
 }finally{await Emulation.setCPUThrottlingRate({rate:1});await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
