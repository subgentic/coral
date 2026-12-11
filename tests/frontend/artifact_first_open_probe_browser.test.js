// cdp-manual: first-open diagnostic for task #25608; compare isolated builds, run it with --only artifact_first_open_probe
// First-open diagnostic for #25608; real bytes and requests on the isolated runner.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const CDP=require('./helpers/cdp'),{coralReady,waitFor,framesJs}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
const text='# First open\n\n'+Array.from({length:400},(_,i)=>`## Section ${i}\n\nParagraph ${i} with **bold**, \`code\` and a [link](https://example.com/${i}).\n\n| a | b | c |\n|---|---|---|\n| ${i} | x | y |\n`).join('\n');
(async()=>{
 assert.ok(process.env.CORAL_TEST_DATA_DIR,'isolated server only');
 const hex=crypto.createHash('sha256').update(text).digest('hex'),dir=path.join(process.env.CORAL_TEST_DATA_DIR,'artifacts','objects');
 fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,hex),text);fs.writeFileSync(path.join(dir,hex+'.json'),JSON.stringify({name:'first-open.md',media_type:'text/markdown',size:Buffer.byteLength(text),digest:hex}));
 const c=await CDP({port:Number(process.env.CDP_PORT)}),{Page,Runtime,Emulation,Network,Performance}=c;
 const ev=async expression=>{const r=await Runtime.evaluate({expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const metrics=async()=>Object.fromEntries((await Performance.getMetrics()).metrics.map(m=>[m.name,m.value]));
 const results={revision:process.env.PROBE_REVISION,bytes:Buffer.byteLength(text),samples:[]};
 try{
  await Page.enable();await Network.enable();await Performance.enable();await Network.setCacheDisabled({cacheDisabled:true});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE});await Page.loadEventFired();await coralReady(ev);
   const m0=await metrics();
   await ev(`window.__coldStart=performance.now();import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${hex}',{filename:'first-open.md',mediaType:'text/markdown',sourceNamed:true,server:'local'}));true`);
   await waitFor(ev,`(()=>{const d=document.getElementById('artifact-viewer');return d&&!d.hidden&&!d.hasAttribute('aria-busy')&&d.querySelectorAll('.artifact-viewer-markdown h2').length===400})()`,'cold document visible',{timeout:180000});
   await ev(framesJs(2));const m1=await metrics();
   const sample=await ev(`({width:${width},totalMs:performance.now()-window.__coldStart,requests:performance.getEntriesByType('resource').filter(x=>x.startTime>=window.__coldStart).map(x=>({url:new URL(x.name).pathname,startMs:x.startTime-window.__coldStart,endMs:x.responseEnd-window.__coldStart,durationMs:x.duration,bytes:x.transferSize}))})`);
   for(const k of ['ScriptDuration','RecalcStyleDuration','LayoutDuration'])sample[k+'Ms']=(m1[k]-m0[k])*1000;
   results.samples.push(sample);console.log(JSON.stringify(sample));
  }
  if(process.env.PROBE_OUT)fs.writeFileSync(process.env.PROBE_OUT,JSON.stringify(results,null,2));
 }finally{await c.close();fs.rmSync(path.join(dir,hex),{force:true});fs.rmSync(path.join(dir,hex+'.json'),{force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
