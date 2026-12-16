const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const {openBoardPage}=require('./helpers/team_board');
const {removeBoards}=require('./helpers/board_cleanup');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const shot=require('./helpers/scene_shots')(Page);const board='meaning-tap-'+Date.now().toString(36);
 const api=(path,body)=>ev(`fetch(${JSON.stringify(path)},{method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(r=>r.json())`);
 const tap=async(x,y)=>{await client.Input.dispatchTouchEvent({type:'touchStart',touchPoints:[{x,y}]});await client.Input.dispatchTouchEvent({type:'touchEnd',touchPoints:[]});};
 try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});await Emulation.setTouchEmulationEnabled({enabled:true});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','settings');
 await api(`/api/board/${board}/subscribe`,{subscriber_id:'writer',job_title:'Writer'});
 await api(`/api/board/${board}/messages`,{subscriber_id:'writer',content:'The slice [Read the notes](https://example.invalid/notes).\n\nThe gate passes. The next line stays readable.'});
 await ev(`localStorage.setItem('coral.board.view','chat');true`);await openBoardPage(ev,waitFor,board);
 await waitFor(`document.querySelector('#mb-messages .glossary-word')`,'glossary word');
 await ev(`document.querySelector('#mb-messages .glossary-word').scrollIntoView({block:'center'});true`);
 await shot('glossary-phone-390-unopened');
 const geometry=await ev(`(()=>{const n=document.querySelector('#mb-messages .glossary-word'),b=n.getBoundingClientRect(),p=getComputedStyle(n,'::after');return {x:b.x,y:b.y,w:b.width,h:b.height,after:{width:p.width,height:p.height},targets:[...document.querySelectorAll('#mb-messages a,#mb-messages button')].filter(e=>{const r=e.getBoundingClientRect();return r.bottom>0&&r.top<innerHeight}).map(e=>{const r=e.getBoundingClientRect();return {text:e.textContent.trim(),x:r.x,y:r.y,w:r.width,h:r.height,center:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('a,button')===e}})}})()`);console.log(JSON.stringify(geometry));
 assert.ok(await ev(`(()=>{const a=document.querySelector('#mb-messages .mb-message-body a'),r=a.getBoundingClientRect();return document.elementFromPoint(r.left+1,r.top+r.height/2)?.closest('a')===a})()`),'adjacent link leading edge retains its own tap');
 assert.ok(geometry.targets.every(t=>t.center),'neighbor link/button centers retain their targets');
 await tap(geometry.x+geometry.w/2,geometry.y+geometry.h/2-20);
 await waitFor(`document.querySelector('.glossary-sheet')`,'tap padded area opens meaning');
 assert.ok(await ev(`document.querySelector('.glossary-sheet').textContent.includes('One small part')`));await shot('glossary-phone-390-meaning');
 // A board update rebuilds the word under the last touch, and the browser says the pointer entered the new one: the open card stays the same card and the focus stays where the person put it (task #27135).
 await ev(`(()=>{window.__card=document.querySelector('.glossary-card');window.__card.querySelector('button').focus();window.__held=document.activeElement.textContent;document.querySelector('#mb-messages .glossary-word').dispatchEvent(new PointerEvent('pointerenter'));return true})()`);
 await new Promise(r=>setTimeout(r,700)); // sleep-ok: a hover opens a card after 300 ms; nothing is to happen
 assert.deepEqual(await ev(`[document.querySelector('.glossary-card')===window.__card,document.activeElement.textContent===window.__held]`),[true,true],'the open card is not rebuilt and keeps the focus where it was');
 console.log('PASS 390px real touch on padded meaning area, neighboring control centers and screenshot capture');
 }finally{await removeBoards(ev,[board]).catch(()=>{});await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
