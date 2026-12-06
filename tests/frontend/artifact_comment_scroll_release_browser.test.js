// #24620: a phone can touch-scroll the document after closing its comments sheet.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const S = `(window.__coralStatic || '/static/')`;
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  await Emulation.setDeviceMetricsOverride({ width:390,height:844,deviceScaleFactor:1,mobile:true });
  await Emulation.setTouchEmulationEnabled({ enabled:true });
  await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
  await ev(`document.documentElement.classList.add('framed-hub');true`);
  await ev(STUB);
  await ev(`(()=>{const old=window.fetch;window.fetch=(u,o)=>new URL(String(u),location.href).pathname==='/api/artifacts/${H3}'?Promise.resolve(new Response('# Scrollable document\\n\\n'+Array.from({length:100},(_,i)=>'Paragraph '+i+': This document must remain touch scrollable after the comments close.').join('\\n\\n'),{headers:{'Content-Type':'text/markdown'}})):old(u,o);return true;})()`);
  const open = async (comments = true) => {
   await ev(`import(${S}+'artifact_viewer.js').then(m=>m.openArtifactViewer('${H3}',{filename:'release-plan.md'})).then(()=>true)`);
   await waitFor(`!!document.querySelector('#artifact-viewer .ac-toggle:not([hidden])')`,'comments ready');
   await waitFor(`document.querySelector('#artifact-viewer').getAttribute('aria-busy')!=='true'`,'document loaded');
   if (!comments) return;
   await ev(`document.querySelector('#artifact-viewer .artifact-viewer-body').scrollTop=120;true`);
   await ev(`if(!document.querySelector('#artifact-viewer .ac-panel').classList.contains('ac-sheet-open'))document.querySelector('#artifact-viewer .ac-toggle').click();true`);
   await waitFor(`document.querySelector('#artifact-viewer .ac-panel').classList.contains('ac-sheet-open')`,'comments open');
  };
  const swipe = async () => {
   const p = await ev(`(()=>{const b=document.querySelector('#artifact-viewer .artifact-viewer-body'),r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(Math.min(r.bottom-30,r.top+300)),top:b.scrollTop,inert:b.inert,panel:document.querySelector('#artifact-viewer .ac-panel').className,busy:document.querySelector('#artifact-viewer').getAttribute('aria-busy')};})()`);
   assert.equal(p.inert,false,'closed comments release document inertness');
   await client.Input.dispatchTouchEvent({type:'touchStart',touchPoints:[{x:p.x,y:p.y}]});
   for(let step=1;step<=12;step++){await client.Input.dispatchTouchEvent({type:'touchMove',touchPoints:[{x:p.x,y:p.y-step*15}]});await ev(framesJs(1));}
   await client.Input.dispatchTouchEvent({type:'touchEnd',touchPoints:[]});
   await ev(framesJs(8));
   const after = await ev(`({top:document.querySelector('#artifact-viewer .artifact-viewer-body').scrollTop})`);
   console.log('touch scroll',JSON.stringify({before:p.top,after:after.top}));
   assert.ok(after.top>p.top+20,'touch swipe scrolls the document after closing comments');
  };
  await open(false); await swipe(); await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click();true`); await ev(framesJs(8));
  for(const path of ['close button','toggle','browser back','replace item','viewer close','Escape','backdrop']) {
   console.log('close path',path); await open();
   if(path==='close button') await ev(`document.querySelector('#artifact-viewer .ac-sheet-close').click();true`);
   if(path==='toggle') await ev(`document.querySelector('#artifact-viewer .ac-toggle').click();true`);
   if(path==='browser back') await ev(`history.back();true`);
   if(path==='replace item'){await ev(`import(${S}+'artifact_viewer.js').then(m=>m.openArtifactViewer('${H3}',{filename:'another.md'})).then(()=>true)`);await waitFor(`document.querySelector('#artifact-viewer').getAttribute('aria-busy')!=='true' && !!document.querySelector('#artifact-viewer .ac-card')`,'replacement loaded');await ev(`document.querySelector('#artifact-viewer .ac-sheet-close').click();true`);}
   if(path==='viewer close') await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click();true`);
   if(path==='Escape'){await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await client.Input.dispatchKeyEvent({type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});}
   if(path==='backdrop') await ev(`document.querySelector('#artifact-viewer').click();true`);
   if(['viewer close','Escape','backdrop'].includes(path)){await waitFor(`document.querySelector('#artifact-viewer').hidden`,'viewer dismissed');await ev(framesJs(8));await open(false);if(await ev(`document.querySelector('#artifact-viewer .ac-panel').classList.contains('ac-sheet-open')`))await ev(`document.querySelector('#artifact-viewer .ac-sheet-close').click();true`);}
   await waitFor(`!document.querySelector('#artifact-viewer .ac-panel').classList.contains('ac-sheet-open')`,'comments closed: '+path);
   await ev(framesJs(15));
   if(['close button','toggle','browser back'].includes(path)) assert.equal(await ev(`document.querySelector('#artifact-viewer .artifact-viewer-body').scrollTop`),120,'closing the sheet preserves document scroll position');
   await swipe();
   if(process.env.CORAL_SCREENSHOT_DIR && path==='close button'){const fs=require('node:fs');fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/comment-sheet-closed-scrolled-390.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
   await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click();true`);
   await waitFor(`document.querySelector('#artifact-viewer').hidden`,'viewer closed');
   await ev(framesJs(4));
  }
 } finally { await client.close(); }
 console.log('artifact_comment_scroll_release_browser: pass');
})().catch(e=>{console.error(e);process.exit(1);});
