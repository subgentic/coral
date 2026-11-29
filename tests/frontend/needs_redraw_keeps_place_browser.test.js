// #22355: real Needs you refreshes must keep the reading position and keyboard on desktop and phone.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {coralReady, framesJs} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const failures=[];
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.addScriptToEvaluateOnNewDocument({source:"localStorage.setItem('coral-inbox-group-mode','none');localStorage.setItem('coral-inbox-group-review-goal','false');"});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(()=>{const original=window.fetch;window.__scrollAsks=Array.from({length:40},(_,i)=>({kind:'ask',board:'scroll-team',id:i+1,asker:'Writer',text:'Question '+(i+1)+' about the release schedule',at:new Date(Date.now()-i*60000).toISOString()}));window.fetch=(u,o)=>new URL(String(u),location.href).pathname==='/api/operator-asks'?Promise.resolve(Response.json(window.__scrollAsks)):original(u,o);T.state.settings={...T.state.settings,inbox_welcome:'off'};window.switchNavTab('hub-inbox');return true})()`);
   await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>import((window.__coralStatic||'/static/')+'inbox_tab.js')).then(m=>m.selectInboxTab('needs')).then(()=>true)`);
   await waitFor(`document.querySelectorAll('.needs-ledger .nl-row').length===40`,'forty real question records');
   // sleep-ok: observe a complete 30s live refresh window, with no click or synthetic action.
   await ev(`(()=>{const sc=document.getElementById('group-table-view');document.activeElement?.blur();sc.scrollTop=sc.scrollHeight;window.__bottom={top:sc.scrollTop,height:sc.scrollHeight,start:performance.now()};return true})()`);
   await waitFor(`performance.now()-window.__bottom.start>31000`,'one full unattended live refresh window',35000);
   const bottom=await ev(`(()=>{const sc=document.getElementById('group-table-view');return{before:window.__bottom.top,after:sc.scrollTop,beforeHeight:window.__bottom.height,height:sc.scrollHeight}})()`);
   console.log('BOTTOM',JSON.stringify({width,...bottom}));
   if(Math.abs(bottom.after-bottom.before)>1)failures.push(width+' unattended bottom reading moved: '+JSON.stringify(bottom));
   for(const trigger of ['poll','count','external-answer','own-result']){
    const before=await ev(`(()=>{document.querySelectorAll('.nl-group-toggle[aria-expanded=false]').forEach(b=>b.click());const rows=[...document.querySelectorAll('.needs-ledger .nl-row')],r=rows[20],b=r;r.scrollIntoView({block:'center',behavior:'instant'});b.focus({preventScroll:true});window.__reading={key:r.dataset.needsKey,control:b.className,root:document.querySelector('.needs-ledger')};window.__scrollSpots=[];for(let n=r.parentElement;n;n=n.parentElement)if(n.scrollTop>0)window.__scrollSpots.push([n,n.scrollTop]);const p=document.scrollingElement;if(p?.scrollTop&&!window.__scrollSpots.some(([n])=>n===p))window.__scrollSpots.push([p,p.scrollTop]);return{focused:document.activeElement===b,key:r.dataset.needsKey,tops:window.__scrollSpots.map(([n,t])=>({id:n.id,top:t})),y:r.getBoundingClientRect().top}})()`);
    assert.ok(before.focused,'the reading row really has keyboard focus');
    assert.ok(before.tops.some(x=>x.top>500),width+' actual reading scroller is well below top: '+JSON.stringify(before));
    await ev(`(async()=>{const base=window.__coralStatic||'/static/';if(${JSON.stringify(trigger)}==='poll')window.__scrollAsks[0].text+=' updated';if(${JSON.stringify(trigger)}==='count')window.__scrollAsks.push({kind:'ask',board:'scroll-team',id:99,asker:'Writer',text:'New count question',at:new Date(0).toISOString()});if(${JSON.stringify(trigger)}==='external-answer')window.__scrollAsks=window.__scrollAsks.filter(a=>a.id!==1);await(await import(base+'operator_asks.js')).refreshOperatorAsks(true);if(${JSON.stringify(trigger)}==='own-result'){const began={table:null};document.dispatchEvent(new CustomEvent('coral:action-start',{detail:began}));delete document.getElementById('group-table-view').dataset.drawn;document.dispatchEvent(new CustomEvent('coral:action-result',{detail:began}));}return true})()`);
    await ev(framesJs(8));
    const after=await ev(`(()=>{const r=[...document.querySelectorAll('.needs-ledger .nl-row')].find(r=>r.dataset.needsKey===window.__reading.key),a=document.activeElement;return{key:a?.closest('.nl-row')?.dataset.needsKey,control:a?.className,tops:window.__scrollSpots.map(([n,t])=>({id:n.id,before:t,after:n.scrollTop})),y:r?.getBoundingClientRect().top,redrawn:window.__reading.root!==document.querySelector('.needs-ledger')}})()`);
    console.log('READING',JSON.stringify({width,trigger,before,after}));
    if(after.tops.some(s=>Math.abs(s.after-s.before)>1))failures.push(width+' '+trigger+' scroll moved: '+JSON.stringify(after));
    if(after.key!==before.key)failures.push(width+' '+trigger+' focus left the reading row: '+JSON.stringify(after));
   }
  }
  assert.deepEqual(failures,[]);
 }finally{await client.close()}
})().catch(e=>{console.error(e);process.exit(1)});
