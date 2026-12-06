// #24620: a phone can touch-scroll the document after closing its comments sheet.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, Input, ev, waitFor, PRELOAD, install } = await connect();
 const S = `(window.__coralStatic || '/static/')`;
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  await Emulation.setDeviceMetricsOverride({ width:390,height:844,deviceScaleFactor:1,mobile:true });
  await Emulation.setTouchEmulationEnabled({ enabled:true });
  await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
  await ev(STUB);
  await ev(`(()=>{const old=window.fetch;window.fetch=(u,o)=>new URL(String(u),location.href).pathname==='/api/artifacts/${H3}'?Promise.resolve(new Response('# Scrollable document\\n\\n'+Array.from({length:100},(_,i)=>'Paragraph '+i+': This document must remain touch scrollable after the comments close.').join('\\n\\n'),{headers:{'Content-Type':'text/markdown'}})):old(u,o);return true;})()`);
  const open = async () => {
   await ev(`import(${S}+'artifact_viewer.js').then(m=>m.openArtifactViewer('${H3}',{filename:'release-plan.md'})).then(()=>true)`);
   await waitFor(`!!document.querySelector('#artifact-viewer .ac-toggle:not([hidden])')`,'comments ready');
   await ev(`document.querySelector('#artifact-viewer .ac-toggle').click();true`);
   await waitFor(`document.querySelector('#artifact-viewer .ac-panel').classList.contains('ac-sheet-open')`,'comments open');
  };
  const swipe = async () => {
   const p = await ev(`(()=>{const b=document.querySelector('#artifact-viewer .artifact-viewer-body'),r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(Math.min(r.bottom-30,r.top+300)),top:b.scrollTop,inert:b.inert};})()`);
   assert.equal(p.inert,false,'closed comments release document inertness');
   await Input.synthesizeScrollGesture({x:p.x,y:p.y,yDistance:-220,speed:400,gestureSourceType:'touch'});
   await ev(framesJs(8));
   assert.ok(await ev(`document.querySelector('#artifact-viewer .artifact-viewer-body').scrollTop>${p.top}+20`),'touch swipe scrolls the document after closing comments');
  };
  for(const path of ['close button','toggle','browser back','replace item']) {
   await open();
   if(path==='close button') await ev(`document.querySelector('#artifact-viewer .ac-sheet-close').click();true`);
   if(path==='toggle') await ev(`document.querySelector('#artifact-viewer .ac-toggle').click();true`);
   if(path==='browser back') await ev(`history.back();true`);
   if(path==='replace item') await ev(`import(${S}+'artifact_viewer.js').then(m=>m.openArtifactViewer('${H3}',{filename:'another.md'})).then(()=>true)`);
   await waitFor(`!document.querySelector('#artifact-viewer .ac-panel').classList.contains('ac-sheet-open')`,'comments closed: '+path);
   await ev(framesJs(15)); await swipe();
   await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click();true`);
   await waitFor(`document.querySelector('#artifact-viewer').hidden`,'viewer closed');
   await ev(framesJs(4));
  }
 } finally { await client.close(); }
 console.log('artifact_comment_scroll_release_browser: pass');
})().catch(e=>{console.error(e);process.exit(1);});
