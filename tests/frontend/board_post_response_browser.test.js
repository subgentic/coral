// #27469: the saved POST is shown before a messages read finishes, including an
// already-running poll. Real board; phone 390, 80 ms network latency and CPU x4.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const B = 'post-response-' + Date.now().toString(36);
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
  await ev(`fetch('/api/board/${B}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',session_name:'writer'})}).then(r=>r.ok)`);
  await ev(`window.selectBoardProject('${B}');true`);
  await waitFor(`document.getElementById('mb-post-input') && !document.querySelector('#mb-messages .loading-indicator')`,'board ready',15000);
  await ev(`(async()=>{window.__bp=await import((window.__coralStatic||'/static/')+'board_poll.js');window.__bs=(await import((window.__coralStatic||'/static/')+'board_state.js')).bs;return true})()`);
  await waitFor(`window.__bs._loadedProject==='${B}'`,'initial page loaded',15000);
  await client.Network.enable(); await client.Network.emulateNetworkConditions({offline:false,latency:80,downloadThroughput:-1,uploadThroughput:-1});
  await Emulation.setCPUThrottlingRate({rate:4});
  await ev(`(()=>{const inner=window.fetch;window.__postProbe={hold:false,waiting:[],reads:0};window.fetch=async(u,o={})=>{const p=window.__postProbe;const r=await inner(u,o);if(String(u).includes('/board/${B}/messages/all')){p.reads++;if(p.hold)await new Promise(resolve=>p.waiting.push(resolve));}if(o.method==='POST'&&String(u).endsWith('/board/${B}/messages'))p.response=performance.now();return r;};return true})()`);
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
  await ev(`fetch('/api/board/${B}/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',content:'between-poll-and-own'})}).then(r=>r.ok)`);
  await ev(`(()=>{const p=window.__postProbe;setTimeout(()=>{p.hold=false;p.waiting.splice(0).forEach(r=>r());},1200);return true})()`); // sleep-ok: controlled in-flight read, not an observation delay
  const held = await send('own-during-held-poll');
  console.log('held poll:',JSON.stringify(held));
  await waitFor(`!window.__bs._staleRows && document.getElementById('mb-messages').textContent.includes('between-poll-and-own')`,'queued reconciliation fills the intervening post',15000);
  await ev(framesJs(3));
  assert.ok(held.responseToPaint<600,'POST row waits on the in-flight GET: '+JSON.stringify(held));
  assert.equal(await ev(`window.__bs._allMessages.filter(m=>m.content==='own-during-held-poll').length`),1,'one saved message in state');
  assert.equal(await ev(`[...document.querySelectorAll('#mb-messages .mb-message-body')].filter(n=>n.textContent.includes('own-during-held-poll')).length`),1,'one row after reconciliation');
  assert.equal(await ev(`window.__bs._totalMessages`),await ev(`window.__bs._allMessages.length`),'count reconciles');
  console.log('PASS own POST draws before held poll, intervening post retained, no duplicate');
 } finally {await removeBoards(ev,[B]).catch(()=>{});await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
