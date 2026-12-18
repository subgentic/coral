// #27469: the saved POST is shown before a messages read finishes, including an
// already-running poll. Real board; phone 390, 80 ms network latency and CPU x4.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const B = 'post-response-' + Date.now().toString(36), C = B + '-other', problems = [];
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
  await ev(`fetch('/api/board/${B}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',session_name:'writer'})}).then(r=>r.ok)`);
  for (let i=0;i<70;i++) { const r=await fetch(BASE+`/api/board/${B}/messages`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',content:'Older row '+i})}); assert.ok(r.ok); }
  await ev(`window.selectBoardProject('${B}');true`);
  await waitFor(`document.getElementById('mb-post-input') && !document.querySelector('#mb-messages .loading-indicator')`,'board ready',15000);
  await ev(`(async()=>{window.__bp=await import((window.__coralStatic||'/static/')+'board_poll.js');window.__bs=(await import((window.__coralStatic||'/static/')+'board_state.js')).bs;return true})()`);
  await waitFor(`window.__bs._loadedProject==='${B}'`,'initial page loaded',15000);
  await ev(`(async()=>{window.__bw=await import((window.__coralStatic||'/static/')+'board_window.js');await window.__bw.loadEarlierMessages();window.__oldest=window.__bs._allMessages[0].id;window.__historyCount=window.__bs._allMessages.length;return true})()`);
  assert.ok(await ev(`window.__historyCount>50`),'earlier history loaded');
  await client.Network.enable(); await client.Network.emulateNetworkConditions({offline:false,latency:80,downloadThroughput:-1,uploadThroughput:-1});
  await Emulation.setCPUThrottlingRate({rate:4});
  await ev(`(()=>{const inner=window.fetch;window.__postProbe={hold:false,waiting:[],reads:0};window.fetch=async(u,o={})=>{const p=window.__postProbe;const r=await inner(u,o);if(String(u).includes('/board/${B}/messages/all')){p.reads++;if(p.hold||(p.holdAfter&&String(u).includes('after_id=')))await new Promise(resolve=>p.waiting.push(resolve));}if(o.method==='POST'&&String(u).endsWith('/board/${B}/messages')){if(p.holdPost){await new Promise(resolve=>p.postRelease=resolve);const data=await r.json();return new Response(JSON.stringify({...data,...p.extra}),{status:200,headers:{'Content-Type':'application/json'}});}p.response=performance.now();}return r;};return true})()`);
  const send = async text => {
   await ev(`(()=>{const p=window.__postProbe;p.response=0;p.shown=0;p.start=performance.now();const box=document.getElementById('mb-messages');const ob=new MutationObserver(()=>{if(box.textContent.includes('${text}'))requestAnimationFrame(()=>{if(!p.shown)p.shown=performance.now();ob.disconnect();});});ob.observe(box,{childList:true,subtree:true});const i=document.getElementById('mb-post-input');i.value='${text}';i.focus();return true})()`); // raf-ok: measure the paint frame after row insertion; waitFor below bounds a hidden-page failure
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await client.Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   try { await waitFor(`window.__postProbe.shown>0`,'own post painted',15000); } catch(e) { console.log(await ev(`JSON.stringify({probe:window.__postProbe,project:window.__bs.currentProject,loaded:window.__bs._loadedProject,messages:window.__bs._allMessages,input:document.getElementById('mb-post-input')?.value,toasts:[...document.querySelectorAll('.toast')].map(t=>t.textContent)})`)); throw e; }
   return ev(`(()=>{const p=window.__postProbe;return {enterToPaint:Math.round(p.shown-p.start),responseToPaint:Math.round(p.shown-p.response)}})()`);
  };
  console.log('390 / 80 ms / CPU x4:',JSON.stringify(await send('measured-own-post')));
  await waitFor(`!window.__bs._staleRows`,'initial send reconciled',15000);
  // Capture an old snapshot, then save a different agent's post and our own.
  await ev(`window.__postProbe.hold=true;window.__bp._pollNewMessages();true`);
  await waitFor(`window.__postProbe.waiting.length>0`,'old poll held',10000);
  for(let i=0;i<55;i++){const r=await fetch(BASE+`/api/board/${B}/messages`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',content:'between-poll-and-own '+i})});assert.ok(r.ok);}
  await ev(`(()=>{const p=window.__postProbe;setTimeout(()=>{p.hold=false;p.waiting.splice(0).forEach(r=>r());},1200);return true})()`); // sleep-ok: controlled in-flight read, not an observation delay
  const held = await send('own-during-held-poll');
  console.log('held poll:',JSON.stringify(held));
  await waitFor(`!window.__bs._staleRows && window.__bs._allMessages.filter(m=>m.content.startsWith('between-poll-and-own ')).length===55`,'queued reconciliation fills the intervening post',15000);
  await ev(framesJs(3));
  assert.ok(held.responseToPaint<600,'POST row waits on the in-flight GET: '+JSON.stringify(held));
  assert.equal(await ev(`window.__bs._allMessages.filter(m=>m.content==='own-during-held-poll').length`),1,'one saved message in state');
  assert.equal(await ev(`[...document.querySelectorAll('#mb-messages .mb-message-body')].filter(n=>n.textContent.includes('own-during-held-poll')).length`),1,'one row after reconciliation');
  if(!await ev(`window.__bs._allMessages.some(m=>m.id===window.__oldest)&&window.__bs._allMessages.length>window.__historyCount`)) problems.push('reconciliation dropped loaded history');
  assert.equal(await ev(`window.__bs._totalMessages`),127,'server total reconciles');
  await ev(`(async()=>{window.__be=await import((window.__coralStatic||'/static/')+'board_export.js');window.__be.toggleSelectMode();document.querySelector('.mb-select-checkbox[data-msg-id="'+window.__oldest+'"]').click();return true})()`);
  await send('own-with-selection');
  await waitFor(`window.__bs._countedTotal===128`,'selected send reconciled',10000);
  assert.ok(await ev(`window.__bs._allMessages.some(m=>m.id===window.__oldest)&&document.querySelector('.mb-select-checkbox[data-msg-id="'+window.__oldest+'"]')?.checked`),'loaded and selected old row survives sending');
  await ev(`window.__be.cancelSelectMode();true`);
  // A response after a team switch clears only the unchanged sent words and
  // still reports Sent, asleep, or a picture warning; it never draws in B.
  await ev(`fetch('/api/board/${C}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',session_name:'other'})}).then(r=>r.ok)`);
  for (const [n,extra,toast,draft] of [[0,{},'Sent',''],[1,{asleep:[{note:'Writer is asleep; message waits.'}]},'Writer is asleep',''],[2,{pictures_not_saved:true,pictures_warning:'Pictures not saved: test warning'},'Pictures not saved: test warning','A new draft for B']]) {
   await ev(`window.selectBoardProject('${B}');true`); await waitFor(`window.__bs._loadedProject==='${B}'`,'return to A',15000);
   await ev(`(async()=>{window.__composer=await import((window.__coralStatic||'/static/')+'board_composer.js');document.querySelectorAll('.toast').forEach(t=>t.remove());const p=window.__postProbe;p.holdPost=true;p.postRelease=null;p.extra=${JSON.stringify(extra)};document.getElementById('mb-post-input').value='switch-own-${n}';window.__composer.postBoardMessage();return true})()`);
   await waitFor(`!!window.__postProbe.postRelease`,'POST answer held',10000);
   await ev(`window.selectBoardProject('${C}');true`); await waitFor(`window.__bs._loadedProject==='${C}'`,'team B loaded',15000);
   if(draft) await ev(`document.getElementById('mb-post-input').value=${JSON.stringify(draft)};true`);
   await ev(`window.__postProbe.holdPost=false;window.__postProbe.postRelease();true`);
   try { await waitFor(`[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes(${JSON.stringify(toast)}))`,'send receipt after switch',3000); } catch { problems.push('missing receipt after switch '+n); }
   if(await ev(`document.getElementById('mb-post-input').value`)!==draft) problems.push('wrong draft after switch '+n);
   assert.ok(!await ev(`document.getElementById('mb-messages').textContent.includes('switch-own-${n}')`),'A post never drawn in B');
  }
  // #27513: leave A while the catch-up read after a saved POST is out, return: the
  // reloaded page gets no old cursor, so rows loaded by scrolling up stay.
  await ev(`window.selectBoardProject('${B}');true`); await waitFor(`window.__bs._loadedProject==='${B}'`,'back on A',15000);
  await ev(`window.__postProbe.holdAfter=true;true`);
  await send('own-then-leave');
  await waitFor(`window.__postProbe.waiting.length>0`,'catch-up read held',10000);
  await ev(`window.selectBoardProject('${C}');true`); await waitFor(`window.__bs._loadedProject==='${C}'`,'left for B',15000);
  await ev(`(()=>{window.__postProbe.waiting.splice(0).forEach(r=>r());return true})()`); // the old read answers while on B; reads after_id stay held
  await ev(`window.selectBoardProject('${B}');true`); await waitFor(`window.__bs._loadedProject==='${B}'`,'returned to A',15000);
  await ev(`(async()=>{await window.__bw.loadEarlierMessages();window.__afterUp=window.__bs._allMessages.length;window.__upOldest=window.__bs._allMessages[0].id;return true})()`);
  await ev(`window.__bp._pollNewMessages();true`); // the first poll after the return, read after scrolling up
  await waitFor(`window.__postProbe.waiting.length>0`,'poll after return held',10000);
  await ev(`(()=>{const p=window.__postProbe;p.holdAfter=false;p.waiting.splice(0).forEach(r=>r());return true})()`);
  await ev(framesJs(3));
  for (let i=0;i<2;i++) { await ev(`(async()=>{await window.__bp._pollNewMessages();const box=document.getElementById('mb-messages');box.scrollTop=box.scrollHeight;return true})()`); await ev(framesJs(2)); }
  const back = await ev(`({stale:window.__bs._staleRows,cursor:!!window.__bs._postedRead,n:window.__bs._allMessages.length,up:window.__afterUp,kept:window.__bs._allMessages.some(m=>m.id===window.__upOldest)})`);
  if (back.stale || back.cursor || !back.kept || back.n < back.up) problems.push('old catch-up cursor reused after leaving A mid-read: '+JSON.stringify(back));
  assert.deepEqual(problems,[]);
  console.log('PASS immediate own POST, loaded history retained, queued gap merge, team-switch receipts and draft isolation, no old catch-up cursor after a return');
 } finally {await removeBoards(ev,[B,C]).catch(()=>{});await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
