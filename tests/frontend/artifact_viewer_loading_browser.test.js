// #25608: a slow first open names its file and says Loading; a failed read can retry.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {connect}=require('./agent_view_harness'),{coralReady}=require('./helpers/wait');
const {STUB,HEX}=require('./helpers/comments_scale'),{BASE}=require('./test_base');
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect(),failures=[];
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(STUB({filename:'first-open.md',content:'# Ready after retry',mediaType:'text/markdown',comments:[],draftsSupported:false}));
   await ev(`(()=>{const real=window.fetch;window.__fileReads=0;window.fetch=async(u,o)=>{if(new URL(String(u),location.href).pathname==='/api/artifacts/${HEX}') {window.__fileReads++;if(window.__fileReads===1){await new Promise(r=>window.__releaseLoad=r);return new Response('Unavailable',{status:503});}}return real(u,o);};return true;})()`);
   await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${HEX}',{filename:'first-open.md',mediaType:'text/markdown'}));true`);
   await waitFor(`!!window.__releaseLoad&&!!document.querySelector('.av-opening-wait')`,'slow opening frame');
   const waiting=await ev(`(()=>{const title=document.querySelector('.artifact-viewer-title'),line=document.querySelector('.artifact-viewer-opening-status');return{title:title.textContent,visible:getComputedStyle(title).visibility==='visible',loading:!!line&&getComputedStyle(line).visibility==='visible'&&/Loading/.test(line.textContent)};})()`);
   if(waiting.title!=='first-open.md'||!waiting.visible||!waiting.loading)failures.push({width,waiting});
   await shot('loading-'+width);
   await ev(`window.__releaseLoad();true`);
   await waitFor(`!!document.querySelector('.inline-preview-error')&&!document.querySelector('#artifact-viewer').hasAttribute('aria-busy')`,'failed read shown');
   const retry=await ev(`(()=>{const e=document.querySelector('.inline-preview-error'),b=[...e.querySelectorAll('button')].find(b=>b.textContent==='Retry');return!!b&&getComputedStyle(e).visibility==='visible';})()`);
   if(!retry)failures.push({width,error:'Retry missing'});
   await shot('error-'+width);
   if(retry){await ev(`[...document.querySelectorAll('.inline-preview-error button')].find(b=>b.textContent==='Retry').click();true`);await waitFor(`document.querySelector('.artifact-viewer-markdown h1')?.textContent==='Ready after retry'&&!document.querySelector('#artifact-viewer').hasAttribute('aria-busy')`,'retry renders document');assert.equal(await ev(`window.__fileReads`),2,'one retry, no duplicate reads');}
  }
  // A local HTML frame may never notify its host; opening still has a deadline.
  for (const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(STUB({filename:'no-frame-event.html',content:'<h1>Frame with no event</h1>',mediaType:'text/html',comments:[],draftsSupported:false}));
   await ev(`(()=>{const create=document.createElement.bind(document);window.__frameWaitStarted=performance.now();window.__suppressedFrameEvents=0;document.createElement=(name,...args)=>{const node=create(name,...args);if(String(name).toLowerCase()==='iframe'){const add=node.addEventListener.bind(node);node.addEventListener=(type,...rest)=>{if(type==='load'||type==='error'){window.__suppressedFrameEvents++;return;}return add(type,...rest);};}return node;};return true;})()`);
   await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${HEX}',{filename:'no-frame-event.html',mediaType:'text/html'}));true`);
   await waitFor(`!!document.querySelector('.artifact-viewer-body iframe[srcdoc]')&&!document.querySelector('#artifact-viewer').hasAttribute('aria-busy')`,'HTML shown despite missing frame events',4000);
   const shown=await ev(`(()=>{const d=document.querySelector('#artifact-viewer'),f=d.querySelector('iframe[srcdoc]');return{events:window.__suppressedFrameEvents,elapsed:performance.now()-window.__frameWaitStarted,visible:getComputedStyle(f).visibility==='visible'&&!d.classList.contains('av-opening'),source:f.srcdoc};})()`);
   assert.ok(shown.events>=2,'load and error callbacks were suppressed');assert.ok(shown.elapsed>=900&&shown.elapsed<4000,JSON.stringify(shown));assert.ok(shown.visible,JSON.stringify(shown));assert.match(shown.source,/Frame with no event/);
   await shot('html-no-frame-event-'+width);
  }
  // A stalled metadata request must not hide a successfully loaded document.
  await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.closeArtifactViewer({confirmed:true}));true`);
  await ev(STUB({filename:'first-open.md',content:'# Body before metadata',mediaType:'text/markdown',comments:[],draftsSupported:false}));
  await ev(`(()=>{const real=window.fetch;window.fetch=async(u,o)=>{if(new URL(String(u),location.href).pathname==='/api/artifacts/${HEX}/versions')await new Promise(r=>window.__releaseVersions=r);return real(u,o);};return true;})()`);
  await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${HEX}',{filename:'first-open.md',mediaType:'text/markdown'}));true`);
  await waitFor(`!!window.__releaseVersions&&document.querySelector('.artifact-viewer-markdown h1')?.textContent==='Body before metadata'&&!document.querySelector('#artifact-viewer').hasAttribute('aria-busy')`,'document precedes metadata');
  assert.match(await ev(`document.querySelector('.artifact-viewer-metadata-status').textContent`),/Versions: Loading/);
  for (const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await new Promise(r=>setTimeout(r,100));
   const box=await ev(`(()=>{const s=document.querySelector('.artifact-viewer-metadata-status').getBoundingClientRect(),h=document.querySelector('.artifact-viewer-header').getBoundingClientRect();return{top:s.top,headerBottom:h.bottom,left:s.left,right:s.right,bottom:s.bottom};})()`);
   assert.ok(box.top>=box.headerBottom&&box.left>=0&&box.right<=width&&box.bottom<=844,JSON.stringify(box));
   await shot('content-before-metadata-'+width);
  }
  await ev(`window.__releaseVersions();true`);
  await waitFor(`!document.querySelector('.artifact-viewer-metadata-status').textContent.includes('Versions: Loading')`,'versions settles independently');
  assert.deepEqual(failures,[]);
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
