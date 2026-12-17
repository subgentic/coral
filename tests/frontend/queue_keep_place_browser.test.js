// #27134: a claim arriving above the Queue row being read keeps that row in place.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs,waitStable}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.addScriptToEvaluateOnNewDocument({source:`(()=>{window.__queueRows=Array.from({length:40},(_,i)=>({id:i+1,agent:'Worker '+(i+1),note:'Test claim '+i,enqueued_at:new Date().toISOString()}));const old=window.fetch;window.fetch=(u,o)=>new URL(String(u),location.origin).pathname==='/api/resources'?Promise.resolve(new Response(JSON.stringify({resources:[{name:'place-probe',slots:1,holders:[],queue:window.__queueRows}]}),{status:200})):old(u,o)})()`});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:850,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/queue'});await Page.loadEventFired();await install();await coralReady(ev);
   const row=`[...document.querySelectorAll('#queue-tab-body .ir-row,#queue-tab-body tr[data-key]')].find(r=>(r.dataset.rowKey||r.dataset.key)==='place-probe-20')`;
   await waitFor(`!!(${row})`,width+' queue target');
   await waitStable(ev, `(()=>{const r=(${row});return [r?.className,r?.getBoundingClientRect().height,document.querySelector('#queue-tab-body').scrollHeight]})()`, width+' Queue initial row layout');
   await ev(`(${row}).scrollIntoView({block:'center'});true`);await ev(framesJs(3));
   await waitFor(`(()=>{const b=(${row}).getBoundingClientRect();return b.top>=0&&b.bottom<innerHeight})()`,width+' target is on screen before update');
   const before=await ev(`(()=>{const b=(${row}).getBoundingClientRect();return {y:b.top,x:Math.round(b.left+Math.min(80,b.width/2)),mouseY:Math.round(b.top+b.height/2)}})()`);
   await client.Input.dispatchMouseEvent({type:'mouseMoved',x:before.x,y:before.mouseY});
   await ev(`(async()=>{window.__queueRows.unshift(...Array.from({length:5},(_,i)=>({id:100+i,agent:'New worker '+i,note:'New claim',enqueued_at:new Date().toISOString()})));await(await import((window.__coralStatic||'/static/')+'automations_queue.js')).refreshQueue();return true})()`);
   await waitFor(`document.querySelector('#queue-tab-body').textContent.includes('New worker 4')`,width+' queue updated');await ev(framesJs(3));
   const after=await ev(`(${row}).getBoundingClientRect().top`);
   assert.ok(Math.abs(after-before.y)<=1,width+' queue row stays within 1px: '+before.y+' -> '+after);
  }
 }finally{await client.close()}
 console.log('PASS Queue row held through new claims at 1280 and 390');
})().catch(e=>{console.error(e);process.exit(1)});
