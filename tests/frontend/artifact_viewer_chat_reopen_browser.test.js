// #26614: use real chat links repeatedly, including a chat redraw while viewing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { safePaused } = require('./helpers/paused');
const { coralReady, nextFrame } = require('./helpers/wait');
const { H2, H3, STUB } = require('./helpers/artifact_versions_stub');
const BASE = require('./test_base').BASE;
const nativePolicy = fs.readFileSync(require('node:path').join(__dirname,'../../coral-go/cmd/coral-app/links.go'),'utf8').match(/const linkInterceptScript = `([\s\S]*?)`/)[1];
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install,select}=await connect();
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  if(process.env.NATIVE_LINK_SHIM)await Page.addScriptToEvaluateOnNewDocument({source:'window.__CORAL_APP__=true;window.__external=[];window._coralOpenExternal=u=>window.__external.push(u);'+nativePolicy});
  let hub=false;
  await client.Network.setBypassServiceWorker({bypass:true});
  await client.Fetch.enable({patterns:[{urlPattern:'*',resourceType:'Document',requestStage:'Response'},{urlPattern:'*/auth/session',requestStage:'Request'}]});
  safePaused(client,async e=>{
   if(e.request.url.endsWith('/auth/session'))return client.Fetch.fulfillRequest({requestId:e.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({authenticated:true,email:'qa@example.com',csrf:'qa-csrf'})).toString('base64')});
   if(!hub||e.responseStatusCode!==200)return client.Fetch.continueRequest({requestId:e.requestId});
   const result=await client.Fetch.getResponseBody({requestId:e.requestId});
   const html=(result.base64Encoded?Buffer.from(result.body,'base64').toString('utf8'):result.body).replace(/"mode":\s*"local"/,'"mode":"cloud"');
   return client.Fetch.fulfillRequest({requestId:e.requestId,responseCode:200,responseHeaders:(e.responseHeaders||[]).filter(h=>!/^content-length$/i.test(h.name)),body:Buffer.from(html).toString('base64')});
  });
  for(const mode of ['local','hub'])for(const width of [1280,390]){
   hub=mode==='hub';
   const tap=async expression=>{await ev(`${expression}.scrollIntoView({block:"center"});true`);await nextFrame(ev);await waitFor(`(()=>{const el=${expression},r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return hit===el||el.contains(hit);})()`,"tap target uncovered",5000).catch(async e=>{throw new Error(e.message+" "+width+" "+expression+" "+await ev(`(()=>{const el=${expression},r=el.getBoundingClientRect();return JSON.stringify({rect:r.toJSON(),hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.outerHTML.slice(0,700),body:document.body.className,wrapper:document.getElementById("terminal-wrapper")?.className});})()`));});const p=await ev(`(()=>{const r=${expression}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);if(width<768){await client.Input.dispatchTouchEvent({type:"touchStart",touchPoints:[p]});await client.Input.dispatchTouchEvent({type:"touchEnd",touchPoints:[]});}else{await client.Input.dispatchMouseEvent({type:"mousePressed",button:"left",clickCount:1,...p});await client.Input.dispatchMouseEvent({type:"mouseReleased",button:"left",clickCount:1,...p});}};
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width<768});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');await ev(STUB);if(hub)assert.equal(await ev(`JSON.parse(document.getElementById('coral-boot').textContent).mode`),'cloud');
   await ev(`window.__trace=[];for(const name of ["click","scroll","focusin"]){document.addEventListener(name,e=>{__trace.push({name,target:e.target.id||e.target.className,t:performance.now(),menu:!!document.querySelector(".chat-file-menu")});if(__trace.length>50)__trace.shift();},true);}true`);
   await ev(`(()=>{const a=__m.add('reopen-agent','R',0,{sleeping:false});a.msgs=[{type:'assistant',text:'[Read the file](coral://artifacts/${H3}) [Another file](coral://artifacts/${H2})'}];return true;})()`);
   await select('reopen-agent');
   await ev(`(async()=>{T.liveChat.showChatView();await T.liveChat.refreshLiveHistory();return true;})()`);
   const link=`document.querySelector('#live-history-messages a.chat-file-ref')`;
   await waitFor(`!!${link}`,width+': real chat link',10000).catch(async e=>{throw new Error(e.message+' DOM '+await ev(`document.getElementById('live-history-messages')?.innerHTML.slice(0,3000)`));});
   for(let round=1;round<=3;round++){
    await tap(`document.querySelectorAll('#live-history-messages a.chat-file-ref')[${round===2?1:0}]`);
    await waitFor(`!!document.querySelector('.chat-file-menu [data-action="preview"]')`,`${width}: file menu round ${round}`,5000).catch(async e=>{throw new Error(e.message+" TRACE "+await ev(`JSON.stringify({trace:__trace,active:document.activeElement.outerHTML.slice(0,400),refs:[...document.querySelectorAll("a.chat-file-ref")].map(a=>({html:a.outerHTML,rect:a.getBoundingClientRect().toJSON()}))})`));});
    await tap(`document.querySelector('.chat-file-menu [data-action="preview"]')`);
    await waitFor(`document.querySelector('#preview-body')?.textContent.includes('Release plan')`,`${width}: open ${round}`,10000);
    await ev(`(async()=>{const a=__m.agents['reopen-agent-id'];const id='step-'+a.msgs.length;a.msgs.push({type:'assistant',text:'Working',tool_uses:[{name:'Bash',tool_use_id:id,input_summary:'Create [push-and-body-edit]'}]},{type:'tool_result',tool_use_id:id,tool_name:'Bash',content:'ok'});await T.liveChat.refreshLiveHistory();return true;})()`);
    await nextFrame(ev);
    assert.ok(await ev(`document.getElementById('preview-pane').getClientRects().length>0`),`${width}: stays open during chat redraw ${round}`);
    if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+`/chat-reopen-${mode}-${width}-${round}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
    await tap(`document.querySelector('.preview-tab.active .preview-tab-close')`);
    await waitFor(`!document.getElementById('preview-pane').getClientRects().length`,`${width}: close ${round}`,5000);
    // A phone closes the file back into its Files sheet; dismiss that sheet to reach Chat again.
    if(width<768)await ev(`window.toggleAgenticPanel(false);true`);
   }
   await ev(`(async()=>{const base=window.__coralStatic||'/static/';const u=await import(base+'utils.js'),b=await import(base+'board_artifacts.js');const box=document.createElement('div');box.id='reopen-board-post';box.style.cssText='position:fixed;inset:100px 20px auto;z-index:1';box.innerHTML='<div class="mb-message-body">'+u.renderMarkdown('[Board file](coral://artifacts/${H3})')+'</div>';document.body.appendChild(box);b.resolveBoardArtifacts(box,'local');return true;})()`);
   for(let round=1;round<=3;round++){
    await tap(`document.querySelector('#reopen-board-post a.board-artifact-link')`);
    await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden]) .artifact-viewer-body h1')`,`${mode} ${width}: board open ${round}`,10000);
    await ev(`document.querySelector('#reopen-board-post .mb-message-body').append(document.createTextNode(' New post'));true`);
    assert.ok(await ev(`!!document.querySelector('#artifact-viewer:not([hidden])')`),'board update retains viewer');
    await tap(`document.querySelector('#artifact-viewer .artifact-viewer-close')`);
    await waitFor(`!document.querySelector('#artifact-viewer:not([hidden])')`,'board viewer closed');
   }
  }
 }catch(error){
  if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/failure.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
  throw error;
 }finally{await client.close();}
 console.log('PASS chat artifact opens three times and survives redraw at desktop and phone');
})().catch(e=>{console.error(e);process.exit(1);});
