// cdp-timeout: 240
// #25228: observe two real 30s clock ticks at each width; polling must leave the resource list where it was read.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');
const FIXTURE = `(() => {
 const at=Date.now(),iso=n=>new Date(at+n).toISOString(); window.__resourceReads=0;
 const resources=Array.from({length:12},(_,i)=>({name:'computer-'+i,slots:2,machine:'Build computer '+i,holders:[{id:i*10+1,agent:'Builder '+i,note:'Run the package tests',granted_at:iso(-180000),lease_until:iso(900000)}],queue:[1,2,3].map(j=>({id:i*10+j+1,agent:'Reviewer '+i+'-'+j,note:'Check the change',place:j,enqueued_at:iso(-240000-j*1000)}))}));
 const real=window.fetch.bind(window);window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;
  const answer=x=>Promise.resolve(new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}}));
  if(p==='/api/resources'){window.__resourceReads++;return answer({resources});}
  if(p==='/api/merges/queues')return answer({queues:[]});
  if(p==='/api/spend-queues')return answer({queues:[]});
  return real(u,o);
 };
})();`;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=require('./helpers/scene_shots')(Page,'queue-redraw');const failures=[];
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Page.addScriptToEvaluateOnNewDocument({source:FIXTURE});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:BASE+'/queue'});await Page.loadEventFired();await install();await coralReady(ev);
   await waitFor(`document.querySelectorAll('#queue-tab-body tr[data-key]').length===48`,'the populated Resources list',15000);await ev(framesJs(3));
   await ev(`(()=>{let b=document.getElementById('queue-tab-body');for(;b;b=b.parentElement)if(/auto|scroll/.test(getComputedStyle(b).overflowY)&&b.scrollHeight>b.clientHeight)break;
    b=b||document.scrollingElement;b.scrollTop=Math.round((b.scrollHeight-b.clientHeight)/2);
    window.__probe={box:b,top:b.scrollTop,row:document.querySelector('#queue-tab-body tr[data-key]'),start:performance.now(),reads:window.__resourceReads,clock:document.querySelector('#queue-tab-body td[data-key="time"], #queue-tab-body .dt-mail-time')?.textContent,shifts:[],positions:[]};
    window.__shiftObserver=new PerformanceObserver(list=>{for(const e of list.getEntries())if(!e.hadRecentInput)window.__probe.shifts.push({value:e.value,sources:(e.sources||[]).map(s=>({node:s.node?.id||s.node?.className,from:s.previousRect.y,to:s.currentRect.y}))});});window.__shiftObserver.observe({type:'layout-shift'});
    return true;})()`);
   await shot(width+'-before');
   // sleep-ok: task #25228 explicitly requires a 60s untouched observation, covering normal 5s polls and two 30s clock ticks.
   await waitFor(`(()=>{const p=window.__probe;p.positions.push({ms:performance.now()-p.start,top:p.box.scrollTop});return performance.now()-p.start>=61000;})()`,'60s of normal queue refreshes',75000);
   await ev(framesJs(2));await shot(width+'-after');
   const result=await ev(`(()=>{const p=window.__probe;window.__shiftObserver.disconnect();return {width:innerWidth,seconds:(performance.now()-p.start)/1000,polls:window.__resourceReads-p.reads,top:p.top,end:p.box.scrollTop,maxDelta:Math.max(...p.positions.map(x=>Math.abs(x.top-p.top))),sameRow:p.row.isConnected,clockBefore:p.clock,clockAfter:document.querySelector('#queue-tab-body td[data-key="time"], #queue-tab-body .dt-mail-time')?.textContent,shifts:p.shifts};})()`);
   console.log('PROBE '+JSON.stringify(result));
   if(result.maxDelta>1)failures.push(width+': Resources scroll moved '+result.maxDelta+'px');
   if(result.shifts.length)failures.push(width+': Resources shifted after first paint '+JSON.stringify(result.shifts));
   if(!result.sameRow)failures.push(width+': unchanged resource row was replaced by the clock');
   assert.notEqual(result.clockBefore,result.clockAfter,'the visible clock advanced while retaining its row');
   assert.ok(result.polls>=5,'normal resource polling ran during observation');
  }
  assert.deepEqual(failures,[]);
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
