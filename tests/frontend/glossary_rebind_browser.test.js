// #27041 review: live rebinds retain Escape dismissal, open card identity and focus.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const {removeBoards}=require('./helpers/board_cleanup');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect(),board='glossary-rebind-'+Date.now().toString(36);
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  await ev(`fetch('/api/board/${board}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',job_title:'Writer'})}).then(r=>r.status)`);
  await ev(`(async()=>{window.__rebind=await import((window.__coralStatic||'/static/')+'glossary.js');const r=document.createElement('article');r.id='rebind-probe';r.style.cssText='position:fixed;top:100px;left:40px;background:var(--bg-primary)';r.innerHTML='<details><summary>More</summary><p>slice</p></details><p class="body">slice and gate</p>';document.body.append(r);await window.__rebind.decorateGlossary(r,{server:'local',board:'${board}'},{opened:true});return true})()`);
  assert.equal(await ev(`document.querySelector('#rebind-probe .body .glossary-word')?.textContent`),'slice','closed details must not consume the first visible word');
  await ev(`document.querySelector('#rebind-probe details').open=true;true`);
  await waitFor(`document.querySelector('#rebind-probe details p .glossary-word')?.textContent==='slice'`,'opening details marks its text');
  await ev(`document.querySelector('#rebind-probe details').open=false;true`);
  await waitFor(`document.querySelector('#rebind-probe .body .glossary-word')?.textContent==='slice'&&!document.querySelector('#rebind-probe details p .glossary-word')`,'closing details restores visible first use');
  await ev(`document.querySelector('#rebind-probe .body .glossary-word').focus();true`);await waitFor(`document.querySelector('.glossary-card')`,'focus opens');
  await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await ev(`window.__rebind.decorateGlossary(document.getElementById('rebind-probe'),{server:'local',board:'${board}'},{opened:true}).then(()=>true)`);
  assert.equal(await ev(`!!document.querySelector('.glossary-card')`),false,'Escape dismissal survives unchanged row rebind');
  await ev(`(()=>{const r=document.getElementById('rebind-probe');r.style.height='120px';r.style.overflowY='auto';r.querySelector('.body').style.marginTop='500px';r.scrollTop=40;window.__scrollBefore=r.scrollTop;return true})()`);
  await ev(`window.__oldWord=document.activeElement;document.querySelector('#rebind-probe .body').append(document.createTextNode(' update'));true`);
  await waitFor(`document.activeElement!==window.__oldWord&&document.activeElement?.matches('.glossary-word')`,'redraw restores word focus');
  assert.equal(await ev(`document.getElementById('rebind-probe').scrollTop`),await ev('window.__scrollBefore'),'redraw focus leaves the scrolled list where the reader put it');
  assert.equal(await ev(`!!document.querySelector('.glossary-card')`),false,'restoring focus after redraw does not reopen dismissed card');
  await client.Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await waitFor(`document.querySelector('.glossary-card')`,'explicit activation reopens');
  await ev(`window.__oldCard=document.querySelector('.glossary-card');window.__oldWord=document.activeElement;document.querySelector('#rebind-probe .body').append(document.createTextNode(' again'));true`);
  await waitFor(`document.activeElement!==window.__oldWord&&document.activeElement?.matches('.glossary-word')`,'open redraw restores word');
  await ev(`window.__afterRebind=performance.now();true`);
  await waitFor(`performance.now()-window.__afterRebind>=300`,'past the blur close timer');
  assert.equal(await ev(`document.querySelector('.glossary-card')===window.__oldCard`),true,'open meaning remains after 300 ms without live reannouncement');
  await ev(`document.querySelector('.glossary-card button').focus();window.dispatchEvent(new Event('resize'));true`);
  assert.equal(await ev(`!!document.querySelector('.glossary-card')`),false,'resize closes meaning');
  assert.equal(await ev(`document.activeElement?.matches('#rebind-probe .glossary-word')`),true,'resize returns keyboard focus to word');
  await ev(`(()=>{document.activeElement?.blur();const r=document.getElementById('rebind-probe');r.style.height='';r.style.overflowY='';r.querySelector('.body').style.marginTop='';const word=r.querySelector('.body .glossary-word');word.dispatchEvent(new PointerEvent('pointerenter'));return true})()`);
  await waitFor(`!!document.querySelector('.glossary-card')`,'hover opens meaning');
  await ev(`(()=>{const r=document.getElementById('rebind-probe');window.__leavingWord=r.querySelector('.body .glossary-word');window.__leavingWord.dispatchEvent(new PointerEvent('pointerleave'));r.querySelector('.body').append(document.createTextNode(' hover update'));return true})()`);
  await waitFor(`document.querySelector('#rebind-probe .body .glossary-word')!==window.__leavingWord`,'hover redraw replaces word within close delay');
  await waitFor(`!document.querySelector('.glossary-card')`,'pointer-leave close survives redraw',2000);
  await ev(`document.getElementById('rebind-probe').remove();true`);
 }finally{await removeBoards(ev,[board]);await client.close()}
 console.log('PASS Escape/rebind, redraw focus, stable open card, resize focus and closed details');
})().catch(e=>{console.error(e);process.exit(1)});
