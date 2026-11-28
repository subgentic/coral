// #22174: the chat file menu's "Show in Finder / Explorer / folder", and the path header without a stray trailing "/".
// The reveal route is faked: this suite never opens the person's file manager.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { themeJs } = require('./helpers/theme');
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});const {data}=await Page.captureScreenshot({format:'png'});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,name+'.png'),Buffer.from(data,'base64'));};
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390])for(const theme of ['light','dark']){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:process.env.CORAL_TEST_URL+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`window.__m.add('reveal-agent','R',1,{session_id:'reveal-1'}); T.render.renderLiveSessions(T.state.liveSessions); window.switchNavTab('agents'); ${themeJs(theme)}; window.__reveals=[]; window.__editors='{"editors":[],"reveal":"Show in Finder"}'; window.__failReveal=false; const original=window.fetch; window.fetch=(u,o)=>{const s=String(u); if(s.includes('/resolve-path?')){const p=new URL(s,location.href).searchParams.get('filepath');return Promise.resolve(new Response(JSON.stringify({filepath:'/Users/someone/Coral-test-builds/'+p,line:0}),{headers:{'Content-Type':'application/json'}}));}if(s.includes('/api/system/editors'))return Promise.resolve(new Response(window.__editors,{headers:{'Content-Type':'application/json'}}));if(s.includes('/reveal-file')){window.__reveals.push({url:s,method:o.method,body:JSON.parse(o.body)});return Promise.resolve(new Response(window.__failReveal?'{"error":"The file does not exist"}':'{"ok":true}',{status:window.__failReveal?400:200,headers:{'Content-Type':'application/json'}}));}return original(u,o);}; true`);
   await ev(`window.selectLiveSession('reveal-agent','claude','reveal-1','local').then(()=>true)`);
   await coralReady(ev,'agentSelected','reveal-1');
   await ev(`Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);
   const menu=async ref=>{
    // Each open reads the editors answer again: it is cached per page, so a new answer needs a reload of the module's promise (the page asks once).
    await ev(`(()=>{document.querySelector('.chat-file-menu')?.remove();const box=document.getElementById('live-history-messages');box.innerHTML='';box.scrollTop=0;const p=document.createElement('p');p.className='chat-bubble';p.textContent='The DMG is built: ';const b=document.createElement('button');b.className='chat-file-ref';b.dataset.fileRef=${JSON.stringify(ref)};b.textContent=${JSON.stringify(ref)};p.append(b);box.append(p);window.__menuRef=b;b.click();return true;})()`);
    await waitFor(`!!document.querySelector('.chat-file-menu')`,'file menu',5000,`({connected:window.__menuRef?.isConnected,requests:window.__m.requests})`);
   };
   await menu('Coral-2.1.23-rc3.dmg');await ev(`document.fonts.ready.then(()=>true)`);await shot(width+'-'+theme+'-menu');
   const item=await ev(`(()=>{const b=document.querySelector('.chat-file-menu [data-action=reveal]');return b&&{text:b.textContent.replace(b.querySelector('.material-icons').textContent,'').trim(),icon:b.querySelector('.material-icons').textContent};})()`);
   assert.ok(item,'a local viewer gets the reveal item');assert.equal(item.text,'Show in Finder');
   const head=await ev(`(()=>{const h=document.querySelector('.chat-file-menu-path');const span=h.firstElementChild;const r=document.createRange();r.selectNodeContents(span);const hb=h.getBoundingClientRect(),sb=span.getBoundingClientRect();return {text:span.textContent,dir:span.getAttribute('dir'),startsWithSlash:span.textContent.startsWith('/'),endsWith:span.textContent.slice(-1),first:h.textContent.slice(0,1)};})()`);
   assert.equal(head.dir,'ltr','the path reads left to right inside the clipping header');assert.equal(head.endsWith,'g','the path ends where the file name ends: no trailing slash');
   assert.deepEqual(await ev(`window.__reveals`),[],'opening the menu shows nothing');
   await ev(`document.querySelector('.chat-file-menu [data-action=reveal]').click();true`);
   await waitFor(`window.__reveals.length===1`,'click calls the reveal route');
   assert.deepEqual(await ev(`window.__reveals[0]`),{url:'/api/sessions/live/reveal-agent/reveal-file',method:'POST',body:{filepath:'Coral-2.1.23-rc3.dmg',session_id:'reveal-1'}});
   assert.equal(await ev(`!!document.querySelector('.chat-file-menu')`),false,'the menu closes');
   await ev(`window.__failReveal=true;true`);await menu('gone.txt');await ev(`document.querySelector('.chat-file-menu [data-action=reveal]').click();true`);await waitFor(`document.body.textContent.includes('The file does not exist')`,'failure toast');
   await menu('coral://artifacts/'+'a'.repeat(64));assert.equal(await ev(`!!document.querySelector('.chat-file-menu [data-action=reveal]')`),false,'an artifact is not a file on this computer');
   // Another computer's agent: nothing shows (the item is for this computer's own file manager).
   await ev(`T.state.servers.push({id:'remote',label:'Other computer',url:'http://other.invalid'});T.state.currentSession.server='remote';true`);
   await menu('index.html');assert.equal(await ev(`!!document.querySelector('.chat-file-menu [data-action=reveal]')`),false,'no reveal for a remote computer');
  }
  console.log('PASS chat file reveal: Show in Finder item for a local viewer only, one request per click, no stray slash');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
