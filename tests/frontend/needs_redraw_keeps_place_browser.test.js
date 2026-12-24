// #28943: the Inbox is really opened (openInboxFolder switches the tab), because its timed polls now run only while it is on screen.
// #22355: real Needs you refreshes must keep the reading position and keyboard on desktop and phone.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {coralReady, framesJs} = require('./helpers/wait');
const {removeBoards} = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const failures=[];
 const board='scroll-team-'+Date.now().toString(36);
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.addScriptToEvaluateOnNewDocument({source:"localStorage.setItem('coral-inbox-group-mode','none');localStorage.setItem('coral-inbox-group-review-goal','false');"});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   if(width===1280)assert.equal(await ev(`fetch('/api/board/${board}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',job_title:'Writer'})}).then(r=>r.status)`),200);
   await ev(`(()=>{const original=window.fetch;window.__scrollAsks=Array.from({length:40},(_,i)=>({kind:'ask',board:'${board}',id:i+1,asker:'Writer',text:'Question '+(i+1)+' about the release schedule',at:new Date(Date.now()-i*60000).toISOString()}));window.__scrollFiles=Array.from({length:8},(_,i)=>({id:(i+1).toString(16).padStart(64,'0'),name:'Reading draft '+i+'.md',produced_by:'Writer',available:true,media_type:'text/markdown',size:20,tags:['for review'],created_at:new Date(Date.now()-i*60000).toISOString()}));window.__scrollGoals=Array.from({length:6},(_,i)=>({id:i+1,board_id:'${board}',title:'Finished goal '+i,state:'active',rollup:{done:2},updated_at:'2026-11-01T00:00:00Z'}));window.__askReads=0;window.fetch=(u,o)=>{const path=new URL(String(u),location.href).pathname;if(path==='/api/operator-asks'){window.__askReads++;return Promise.resolve(Response.json(window.__scrollAsks))}if(path==='/api/goals')return Promise.resolve(Response.json({goals:window.__scrollGoals}));if(path==='/api/team-artifacts')return Promise.resolve(Response.json(window.__reviewFixturePage(u,location.href,{'${board}':window.__scrollFiles})));return original(u,o)};T.state.settings={...T.state.settings,inbox_welcome:'off',goal_done_read:JSON.stringify(window.__scrollGoals.map(g=>'${board}|'+g.id+'|2|'+g.updated_at))};window.switchNavTab('hub-inbox');return true})()`);
   await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>import((window.__coralStatic||'/static/')+'inbox_tab.js')).then(m=>m.openInboxFolder('needs')).then(()=>true)`);
   await ev(`import((window.__coralStatic||'/static/')+'inbox_reviews.js').then(m=>m.refreshReviews(true)).then(()=>true)`);
   await waitFor(`document.querySelectorAll('.needs-ledger .nl-question').length>=40 && document.querySelectorAll('.needs-ledger .nl-file').length===8 && document.querySelectorAll('.needs-ledger [data-needs-key*="goal_done:"]').length===6`,'mixed questions, files and goal cards');
   await ev(`document.fonts.ready.then(()=>true)`);await ev(framesJs(8));
   // sleep-ok: observe a complete 30s live refresh window, with no click or synthetic action.
   // An unchanged refresh draws nothing since #26785 (2359bf3b7a, the toolbar is not rebuilt while idle): the last ask's words change once in the data, so the window's timed poll makes one real update (task #26848).
   // Since #28943 the Inbox's timed polls draw nothing while their data is unchanged, so the window needs a real change for the poll to read: a Hub asks to connect, which the 30s join poll finds and draws (task #29152).
   await ev(`(()=>{const o=window.fetch;window.fetch=function(u,...a){if(String(u&&u.url||u).includes('/api/cloud/link-requests'))return Promise.resolve(new Response(JSON.stringify({requests:[{id:'join-1',hub:'https://hub.example.test',cap_asked:'view',expires_at:new Date(Date.now()+600000).toISOString()}]}),{status:200,headers:{'Content-Type':'application/json'}}));return o.call(this,u,...a)};return true})()`);
   await ev(`(()=>{const sc=document.getElementById('group-table-view');document.activeElement?.blur();sc.scrollTop=sc.scrollHeight;window.__scrollAsks[39].text+=' (edited)';window.__bottom={client:sc.clientHeight,top:sc.scrollTop,min:sc.scrollTop,height:sc.scrollHeight,start:performance.now(),draws:0,watch:true};window.__bottomObserver=new MutationObserver(()=>window.__bottom.draws++);window.__bottomObserver.observe(sc,{childList:true,subtree:true});const sample=()=>{if(!window.__bottom.watch)return;window.__bottom.min=Math.min(window.__bottom.min,sc.scrollTop);requestAnimationFrame(sample)};requestAnimationFrame(sample);return true})()`); // raf-ok: sample frame-visible scroll jumps during the bounded 31s observation; never wait for a frame.
   await waitFor(`performance.now()-window.__bottom.start>31000`,'one full unattended live refresh window',35000);
   const bottom=await ev(`(()=>{const sc=document.getElementById('group-table-view');window.__bottom.watch=false;window.__bottomObserver.disconnect();return{client0:window.__bottom.client,client1:sc.clientHeight,before:window.__bottom.top,after:sc.scrollTop,min:window.__bottom.min,draws:window.__bottom.draws,beforeHeight:window.__bottom.height,height:sc.scrollHeight}})()`);
   console.log('BOTTOM',JSON.stringify({width,...bottom}));
   assert.ok(bottom.draws>0,width+' unattended observation includes a real timed toolbar/list update');
   // The place to keep is the bottom. When the page shell around the list grows the list's viewport (2 px on two Windows CI runs: 702 -> 704 with the same scrollHeight, task #23467), the browser itself clamps scrollTop down by that much, so the expected place is the new bottom, not the old number; with a steady viewport it stays the exact number. A redraw that moves the place still fails: it ends away from the bottom, or dips below it.
   const expectedBottom=bottom.client1>=bottom.client0?Math.min(bottom.before,bottom.height-bottom.client1):bottom.before;
   if(Math.abs(bottom.after-expectedBottom)>1||bottom.min<expectedBottom-1)failures.push(width+' unattended bottom reading moved: '+JSON.stringify(bottom));
   for(const trigger of ['poll','count','external-answer','own-result']){
    const before=await ev(`(()=>{document.querySelectorAll('.nl-group-toggle[aria-expanded=false]').forEach(b=>b.click());const rows=[...document.querySelectorAll('.needs-ledger .nl-row')],r=rows[20],b=r;r.scrollIntoView({block:'center',behavior:'instant'});b.focus({preventScroll:true});window.__reading={key:r.dataset.needsKey,control:b.className,root:document.querySelector('.needs-ledger')};window.__scrollSpots=[];for(let n=r.parentElement;n;n=n.parentElement)if(n.scrollTop>0)window.__scrollSpots.push([n,n.scrollTop]);const p=document.scrollingElement;if(p?.scrollTop&&!window.__scrollSpots.some(([n])=>n===p))window.__scrollSpots.push([p,p.scrollTop]);return{focused:document.activeElement===b,key:r.dataset.needsKey,tops:window.__scrollSpots.map(([n,t])=>({id:n.id,top:t})),y:r.getBoundingClientRect().top}})()`);
    assert.ok(before.focused,'the reading row really has keyboard focus');
    assert.ok(before.tops.some(x=>x.top>500),width+' actual reading scroller is well below top: '+JSON.stringify(before));
    await ev(`(async()=>{const base=window.__coralStatic||'/static/';if(${JSON.stringify(trigger)}==='poll')window.__scrollAsks[0].text+=' updated';if(${JSON.stringify(trigger)}==='count')window.__scrollAsks.push({kind:'ask',board:'${board}',id:99,asker:'Writer',text:'New count question',at:new Date(0).toISOString()});if(${JSON.stringify(trigger)}==='external-answer')window.__scrollAsks=window.__scrollAsks.filter(a=>a.id!==1);await(await import(base+'operator_asks.js')).refreshOperatorAsks(true);if(${JSON.stringify(trigger)}==='own-result'){const began={table:null};document.dispatchEvent(new CustomEvent('coral:action-start',{detail:began}));delete document.getElementById('group-table-view').dataset.drawn;document.dispatchEvent(new CustomEvent('coral:action-result',{detail:began}));}return true})()`);
    await ev(framesJs(8));
    const after=await ev(`(()=>{const r=[...document.querySelectorAll('.needs-ledger .nl-row')].find(r=>r.dataset.needsKey===window.__reading.key),a=document.activeElement;return{key:a?.closest('.nl-row')?.dataset.needsKey,control:a?.className,tops:window.__scrollSpots.map(([n,t])=>({id:n.id,before:t,after:n.scrollTop})),y:r?.getBoundingClientRect().top,redrawn:window.__reading.root!==document.querySelector('.needs-ledger')}})()`);
    console.log('READING',JSON.stringify({width,trigger,before,after}));
    // The place is the row being read, where it sits on screen (task #26696, keep_place.js): a row that goes from ABOVE it (an ask answered elsewhere) shortens the list, so the number scrollTop moves by that row's height to hold the reading row still; what must not move is the reading row.
    if(after.y==null||Math.abs(after.y-before.y)>1)failures.push(width+' '+trigger+' the reading row moved on screen: '+JSON.stringify({before:before.y,after}));
    if(after.key!==before.key)failures.push(width+' '+trigger+' focus left the reading row: '+JSON.stringify(after));
   }
  }
  assert.equal(failures.join('\n'),'','the reading place moved on a refresh (each line is a width, a trigger and what moved):');
 }finally{await removeBoards(ev,[board]);await client.close()}
})().catch(e=>{console.error(e);process.exit(1)});
