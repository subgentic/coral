// Task #27057 (keyboard access, from the v2.1.49 desktop walk): after a click in a page's content, PageDown, the arrows and End moved nothing on the Inbox folders, team page tabs and Analytics: the click
// focused #main-stage, which is not the scroller. A click leaves the keys to the scroller under it; a control keeps its focus and the skip link still lands on the main area.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {removeBoards} = require('./helpers/board_cleanup');
const {guardSettings} = require('./helpers/settings_guard');
const {coralReady, waitStable} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const {Input}=client;
 const guard=await guardSettings(), B='page-keys-'+Date.now().toString(36), problems=[];
 const KEYS={PageDown:34,ArrowDown:40,End:35};
 const press=async key=>{for(const type of ['rawKeyDown','keyUp'])await Input.dispatchKeyEvent({type,key,code:key,windowsVirtualKeyCode:KEYS[key],nativeVirtualKeyCode:KEYS[key]});};
 const click=async p=>{for(const type of ['mousePressed','mouseReleased'])await Input.dispatchMouseEvent({type,x:p.x,y:p.y,button:'left',clickCount:1});};
 const inbox=folder=>`document.getElementById('nav-tab-hub-inbox').click(); import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.showInbox({folder:'${folder}'})).then(()=>true)`;
 const team=tab=>`window.openTeamPage('${B}',{tab:'${tab}'}); true`;
 const TABLE='#group-table-view';
 const PAGES=[['All chats',inbox('all'),TABLE],['Needs you',inbox('needs'),TABLE],['Activity',inbox('activity'),TABLE],['Saved',inbox('saved'),TABLE],['Goals',inbox('goals'),TABLE],['Artifacts',inbox('artifacts'),TABLE],
  ['Analytics',`document.getElementById('nav-tab-tokens').click(); true`,'#cost-dashboard-view'],['team Needs you',team('needs'),'#team-page-scroll'],['team Tasks',team('tasks'),'#team-page-scroll']];
 try{
  assert.ok(process.env.CORAL_TEST_DATA_DIR,'isolated runner only');
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:800,deviceScaleFactor:1,mobile:false});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
   const r=await fetch(BASE+`/api/board/${B}/subscribe`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',job_title:'Writer'})});assert.ok(r.ok);
   for(const [name,open,sel] of PAGES){
    await ev(open);
    const SC=`document.querySelector('${sel}')`;
    await waitFor(`${SC}?.getClientRects().length>0 && ${SC}.clientHeight>100`,`${width}: ${name} is shown`,10000);
    await waitStable(ev,`${SC}.scrollHeight`,`${width}: ${name} has drawn`,500);
    sweep: for(const where of ['middle','left edge']){
     for(const key of Object.keys(KEYS)){
      // A tall end so the page scrolls whatever it holds; put back if a redraw took it.
      await ev(`(()=>{const s=${SC};if(!s.querySelector(':scope > .t27057')){const d=document.createElement('div');d.className='t27057';d.style.cssText='min-height:3000px;flex:0 0 3000px';s.appendChild(d);}document.activeElement?.blur?.();s.scrollTop=0;})()`);
      // A point of plain content inside the scroller: not a control, a row or anything that takes the click.
      const POINT=`(()=>{const s=${SC},r=s.getBoundingClientRect(),h=Math.min(r.bottom,innerHeight)-r.top;const bad=e=>!e||!s.contains(e)||e.closest('button,a,input,textarea,select,summary,label,tr,[data-on-click],[tabindex]:not(${sel},#main-stage)');
       const xs=${where==='middle'?'[r.width/2,r.width*0.7,r.width*0.3,r.width*0.9]':'[3,6,10,16]'};for(const fy of [0.5,0.65,0.8,0.35,0.9,0.2,0.97])for(const dx of xs){const x=r.left+dx,y=r.top+h*fy;if(!bad(document.elementFromPoint(x,y)))return{x,y};}return null;})()`;
      await waitFor(`!!${POINT}`,`${width}: ${name}: a plain ${where} point`,8000);const p=await ev(POINT);
      await click(p);await press(key);
      try{await waitStable(ev,`${SC}.scrollTop`,`${width}: ${name}: ${key} after a ${where} click`,200,{accept:y=>y>0,timeout:2000});}
      catch(e){problems.push(`${width}: ${name}: ${key} after a ${where} click scrolls nothing (focus ${await ev(`document.activeElement?.id||document.activeElement?.tagName`)})`);break sweep;} // one line a page is enough, and a page that fails every key would outlast the runner
     }
    }
   }
  }
  assert.deepEqual(problems,[],problems.join('\n'));
  // A control keeps the focus its click gives it, and the skip link still lands on the main area, which gives the focus up without staying focusable.
  await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','settings');
  await ev(`document.querySelector('.skip-main').focus(); document.querySelector('.skip-main').click(); true`);
  assert.equal(await ev(`document.activeElement.id`),'main-start','the skip link lands at the start of the main area');
  assert.equal(await ev(`document.getElementById('main-stage').hasAttribute('tabindex')`),false,'the area itself takes no focus');
  console.log('PASS PageDown, the arrows and End scroll each page after a click in it, at 1280 and 390');
 }finally{await removeBoards(ev,[B]).catch(()=>{});await guard.restore();await client.close();}
})().catch(e=>{console.error(e.message||e);process.exit(1);});
