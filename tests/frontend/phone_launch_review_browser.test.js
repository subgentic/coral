// #25095: HTML review Comments keep their left edge; launch destinations keep phone navigation.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs}=require('./helpers/wait');
const {seed}=require('./helpers/team_page');
const {removeBoards}=require('./helpers/board_cleanup');
const {draftReviewStub}=require('./helpers/draft_review_stub');
const {BASE}=require('./test_base');
const HEX='c'.repeat(64), TEAM='phone-launch-review';
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const settingsGuard=await require('./helpers/settings_guard').guardSettings();
 const shot=require('./helpers/scene_shots')(Page,'phone-launch-review');
 const failures=[],check=(ok,why)=>{if(!ok)failures.push(why);};
 const navState=()=>ev(`(()=>{const n=document.getElementById('phone-nav'),r=n.getBoundingClientRect(),shown=!!n.getClientRects().length;return {shown,top:r.top,bottom:r.bottom,active:n.querySelector('[aria-current=page]')?.dataset.phoneNav,targets:[...n.querySelectorAll('button')].map(b=>b.getBoundingClientRect().height)};})()`);
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [390,1280]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);await seed(ev,TEAM);
   await require('./helpers/theme').swapTheme(ev,'dark');
   await ev(`(()=>{const real=window.fetch,json=x=>Promise.resolve(new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}}));window.__launches=[];
    window.fetch=(u,o={})=>{const p=new URL(String(u),location.href);
     if(p.pathname==='/api/system/cli-check')return json({found:true,supported:true,signed_in:true,path:'/fixture/claude'});
     if(p.pathname==='/api/launch-disclosure')return json({id:'phone-test',text:'Agents work in their team folder.',seen:true});
     if(p.pathname==='/api/sessions/launch-team'&&o.method==='POST'){window.__launches.push(JSON.parse(o.body));return json({ok:true,trust_folder:true,agents:[{session_name:'Orchestrator',session_id:'sid-1'}]});}
     if(p.pathname==='/api/board/${TEAM}/artifacts/${HEX}/tags'&&o.method==='PUT')return json({tags:JSON.parse(o.body).tags});
     if(p.pathname==='/api/team-artifacts')return json(window.__reviewFixturePage(u,location.href,{'${TEAM}':[{id:'${HEX}',uri:'coral://artifacts/${HEX}',name:'index.html',media_type:'text/html',available:true,tags:['for review'],team:'${TEAM}',board_id:'${TEAM}',produced_by:'Orchestrator',version:2,created_at:new Date().toISOString()}]}));
     if(p.pathname==='/api/artifacts/${HEX}')return Promise.resolve(new Response('<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><body><h1>Todo app</h1><p>Your tasks appear here.</p></body></html>',{headers:{'Content-Type':'text/html'}}));
     if(p.pathname==='/api/artifacts/${HEX}/comments')return json({comments:[],locked:false,you:{kind:'owner',name:'Operator',can_comment:true,can_lock:true},limits:{body:8192}});
     return real(u,o);
    };return true;
   })()`);
   await ev(draftReviewStub(HEX));
   // Use the first Launch action with a stubbed success; no CLI or real agent starts.
   await ev(`import((window.__coralStatic||'/static/')+'first_team.js').then(async m=>{m.firstTeamParts();await m.launch('claude');return true;})`);
   await waitFor(`document.body.classList.contains('live-session-active') && document.querySelector('#live-session-view .terminal-header')?.textContent.includes('Orchestrator')`,'first Launch opens its Orchestrator');
   await ev(`window.showChatView();true`);await ev(framesJs(3));
   let nav=await navState();console.log('chat '+width,JSON.stringify(nav));
   check(await ev(`window.__launches.length===1`),width+': the first Launch used its success route');
   check(width===390?nav.shown&&nav.active==='nav-agents'&&nav.targets.every(h=>h>=44):!nav.shown,width+': chat bottom navigation follows the viewport');
   if(width===390&&nav.shown){
    check(await ev(`document.getElementById('command-pane').getBoundingClientRect().bottom<=document.getElementById('phone-nav').getBoundingClientRect().top+1`),'chat composer stays above bottom navigation');
    await ev(`document.body.classList.add('keyboard-open');true`);check(!(await navState()).shown,'keyboard hides bottom navigation');await ev(`document.body.classList.remove('keyboard-open');true`);
   }
   await shot('chat-'+width);
   // The New team success handler opens its Needs page after launch; exercise that exact handoff.
   await ev(`import((window.__coralStatic||'/static/')+'team_dialogs.js').then(m=>m._openLaunchedTeam('local','${TEAM}','',[{name:'Orchestrator'}],Promise.resolve())).then(()=>true)`);
   await waitFor(`document.body.classList.contains('team-page-active') && document.getElementById('team-page-title')?.textContent.includes('${TEAM}')`,'New team handoff opens its page');await ev(framesJs(3));
   nav=await navState();console.log('team '+width,JSON.stringify(nav));
   check(width===390?nav.shown&&nav.active==='nav-agents':!nav.shown,width+': team bottom navigation follows the viewport');
   if(width===390&&nav.shown)check(await ev(`document.getElementById('team-page-view').getBoundingClientRect().bottom<=document.getElementById('phone-nav').getBoundingClientRect().top+1`),'team content ends above bottom navigation');
   await shot('team-'+width);
   await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${HEX}',{filename:'index.html',board:'${TEAM}'})).then(()=>true)`);
   await waitFor(`!!document.querySelector('#artifact-viewer .artifact-linked-preview iframe') && (!!document.querySelector('#artifact-viewer .ac-panel.ac-sheet-open') || (t=>!!t&&t.getClientRects().length>0)(document.querySelector('#artifact-viewer .ac-toggle')))`,'HTML review and Comments (open by itself in a draft review, or its toggle shown)'); // a draft review opens the sheet on its own and its toggle is display:none then; any other file shows the toggle once its comments are read: tapping before either hit a hidden button at (0,0) (task #26058)
   const before=await ev(`(()=>{const c=document.querySelector('#artifact-viewer .artifact-viewer-content');return {left:c.getBoundingClientRect().left,width:c.clientWidth,scroll:c.scrollLeft};})()`);
   // The sheet may open by itself a moment after the toggle shows (a draft review does, once its drafts are read), and a tap on the toggle then shuts it: tap only while it is shut, and look again (task #26058)
   const sheetOpen=()=>ev(`!!document.querySelector('#artifact-viewer .ac-panel.ac-sheet-open')`);
   for(let k=0;k<4&&!(await sheetOpen());k++){
    if(!(await ev(`(t=>!!t&&t.getClientRects().length>0)(document.querySelector('#artifact-viewer .ac-toggle'))`))){await waitFor(`!!document.querySelector('#artifact-viewer .ac-panel.ac-sheet-open') || (t=>!!t&&t.getClientRects().length>0)(document.querySelector('#artifact-viewer .ac-toggle'))`,'Comments open by itself or its toggle shown');continue;}
    if(width===390){const point=await ev(`(()=>{const r=document.querySelector('#artifact-viewer .ac-toggle').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);await client.Input.dispatchTouchEvent({type:'touchStart',touchPoints:[point]});await client.Input.dispatchTouchEvent({type:'touchEnd',touchPoints:[]});}
    else await ev(`document.querySelector('#artifact-viewer .ac-toggle').click();true`);
    await waitFor(`!!document.querySelector('#artifact-viewer .ac-panel.ac-sheet-open')`,'Comments open after a tap',1500).catch(()=>{});
   }
   await waitFor(`!!document.querySelector('#artifact-viewer .ac-panel.ac-sheet-open')`,'Comments open');
   await waitFor(`document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).every(a=>a.playState==='finished'||a.playState==='idle')`,'Comments transition finished');await ev(framesJs(2));
   const after=await ev(`(()=>{const c=document.querySelector('#artifact-viewer .artifact-viewer-content'),h=c.querySelector('.artifact-viewer-header'),f=c.querySelector('.artifact-viewer-foot');return {left:c.getBoundingClientRect().left,width:c.clientWidth,scroll:c.scrollLeft,scrollWidth:c.scrollWidth,headerLeft:h.getBoundingClientRect().left,headerRight:h.getBoundingClientRect().right,footerMargin:getComputedStyle(f).margin,overflow:[c,...c.querySelectorAll('*')].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).slice(0,12).map(e=>[e.className,e.clientWidth,e.scrollWidth,e.scrollLeft])};})()`);
   console.log('Comments '+width,JSON.stringify({before,after}));
   check(after.scrollWidth<=after.width+1,width+': Comments do not widen review content');
   check(after.scroll===0&&after.headerLeft>=after.left-1&&after.headerRight<=after.left+after.width+1,width+': opening Comments keeps the whole header inside the sheet');
   await shot('comments-'+width);
   await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click();true`);
  }
  assert.deepEqual(failures,[]);console.log('PASS launch navigation and HTML review Comments at390/1280');
 }finally{try{await removeBoards(ev,[TEAM]);}catch{}await settingsGuard.restore();await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
