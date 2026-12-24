// cdp-timeout: 180
// Ten themed local layouts plus source-scoped Hub walks take 110–123s at CPU x20 under eight load processes.
// There are no fixed sleeps to remove; keep every assertion and use the runner's named per-suite budget rather than the 120s global cap.
// #13818: real team targets from independent row links; never answer/open/read the question.
// Needs you on the row library (#22245, task #22474): the goal is the row's group head (its Open goal hover button opens the goal in the Inbox; the title expands the group); with
// Show tasks Off (set for this suite; On draws the task as its own row) the task is the "task #N Title" link on the row's context line (it opens the task in the Inbox).
const assert=require('node:assert/strict');const fs=require('node:fs');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const {connect}=require('./agent_view_harness');const {removeBoards}=require('./helpers/board_cleanup');
const {setupHubWorld}=require('./helpers/hub_world');
const {coralReady}=require('./helpers/wait');const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const {Input}=client;
 const longTitle=('Actual subject task coral://artifacts/'+ 'a'.repeat(64)+' '+ 'long task title '.repeat(20)).slice(0,299)+'X';
 const board='subject-links-'+Date.now().toString(36),failures=[];let goal,task,remoteGoal,remoteTask;const remoteBoard='remote-'+board;
 const api=(method,path,body)=>ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json()}))`);
 const shot=async name=>{const d=process.env.CORAL_SCREENSHOT_DIR;if(d){fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+'/'+name+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}};
 const TASK='#group-table-view .nl-row.nl-question .ir-refs a[href*="/tasks/"]',OPEN_GOAL=t=>`((h)=>h&&([...h.querySelectorAll('.ir-actions button')].find(n=>n.textContent==='Open goal')))([...document.querySelectorAll('#group-table-view .nl-group-head')].find(h=>h.textContent.includes(${JSON.stringify(t)})))`,ROW='#group-table-view .nl-row.nl-question';
 const load=async()=>{await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','settings');};
 const question=async()=>{
  await ev(`(()=>{window.__subjectWrites=[];window.__goalCountReadDone=false;const orig=window.fetch.bind(window);window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;if(p==='/api/operator-asks')return Promise.resolve(new Response(JSON.stringify([{board:${JSON.stringify(board)},board_label:'Subject team',kind:'ask',id:441,asker:'Orchestrator',goal_id:${goal},goal_title:'Actual subject goal',task_id:${task},task_title:${JSON.stringify(longTitle)},text:'@Operator Please check the goal and task before answering.',at:new Date().toISOString()}]),{headers:{'Content-Type':'application/json'}}));if(p==='/api/goals')return new Promise((resolve,reject)=>{window.__releaseGoalCountRead=()=>orig(u,o).then(r=>{window.__goalCountReadDone=true;resolve(r);},reject);});if(o.method&&o.method!=='GET'&&p!=='/api/tracking/event')window.__subjectWrites.push({path:p,method:o.method});return orig(u,o);};return true;})()`);
  await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
  await waitFor(`!!document.querySelector(TASK_SEL)&&!!(${OPEN_GOAL('Actual subject goal')}||document.querySelector('#group-table-view .nl-group-head .ir-more'))`.replace('TASK_SEL',JSON.stringify(TASK)),'both subject links (the goal heading and the task link)');
  await waitFor(`typeof window.__releaseGoalCountRead==='function'`,'deferred Goals count read');
  // The Needs table is drawn again when the review pages' total and completeness arrive (a diagnostic of one failing run in 60 showed `total` null -> 0 and the complete flag flipping in the draw string 176 ms after the Goals read was released): that count is not the one under test, so take the anchor once the table has been still for 600 ms; the Goals count read that is released next must then leave this node alone.
  await require('./helpers/wait').waitStable(ev,`document.getElementById('group-table-view').dataset.drawn`,'the Needs list is still before the Goals count read',600,{timeout:10000});
  await ev(`window.__subjectGoalAnchor=document.querySelector(${JSON.stringify(TASK)});window.__releaseGoalCountRead();true`);
  await waitFor(`window.__goalCountReadDone===true`,'deferred Goals count completion');
  await ev(require('./helpers/wait').framesJs(2));
  assert.equal(await ev(`window.__subjectGoalAnchor===document.querySelector(${JSON.stringify(TASK)})`),true,'deferred counts preserve the same subject link node');
 };
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:"window.__subjectDirectFetch=window.fetch.bind(window);try{localStorage.setItem('coral-inbox-needs-show-tasks','off');}catch{}"});await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD}); await seedNeedsDefaults(Page);await load();
  assert.equal((await api('POST',`/api/board/${board}/subscribe`,{subscriber_id:'orch',job_title:'Orchestrator',session_name:board})).status,200);
  const g=await api('POST',`/api/board/${board}/goals`,{subscriber_id:'Operator',title:'Actual subject goal',outcome:'Read the correct goal',done_when:'Opened without answering'});assert.equal(g.status,201);goal=g.data.id;
  const t=await api('POST',`/api/board/${board}/tasks`,{created_by:'orch',title:longTitle,body:'Target body for the real team task',priority:'medium',goal_id:goal});assert.equal(t.status,201);task=t.data.id;
  for(const [width,height,mobile] of [[1280,900,false],[800,900,false],[390,900,true],[430,900,true],[844,390,true]])for(const theme of ['light','dark']){
   await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile});await Emulation.setTouchEmulationEnabled({enabled:mobile});await load();await ev(`document.documentElement.setAttribute('data-theme',${JSON.stringify(theme)});true`);await question();
   if(width===1280||width===390){
    const geometry=await ev(`(()=>{const a=document.querySelector(${JSON.stringify(TASK)}),c=a.closest('.ir-context,.ir-title-meta'),r=a.getBoundingClientRect(),g=document.createRange();g.selectNodeContents(a);return {text:a.textContent,title:a.getAttribute('title'),aria:a.getAttribute('aria-label')||'',preview:a.hasAttribute('data-ref-preview'),whiteSpace:getComputedStyle(a).whiteSpace,height:r.height,lineHeight:parseFloat(getComputedStyle(a).lineHeight),padding:parseFloat(getComputedStyle(a).paddingTop)+parseFloat(getComputedStyle(a).paddingBottom),contextHeight:c.getBoundingClientRect().height,ctxHtml:c.outerHTML.replace(/>[^<]{60,}</g,'>…<').slice(0,700),ctxDisplay:getComputedStyle(c).display,lines:[...g.getClientRects()].map(r=>r.top),over:document.documentElement.scrollWidth-innerWidth};})()`);
    assert.ok(geometry.whiteSpace==='nowrap'&&geometry.height-geometry.padding<=geometry.lineHeight+1&&geometry.over<=1,width+' '+theme+': long task context stays one line: '+JSON.stringify(geometry));
    assert.ok(geometry.aria.includes(longTitle)&&geometry.title===null&&geometry.preview&&!geometry.text.includes(longTitle),'the complete task title is the link\'s accessible name; hover is the preview card, with no native title over it (task #23893): '+JSON.stringify(geometry.title));
    if(width===1280){const at=await ev(`(()=>{const r=document.querySelector(${JSON.stringify(TASK)}).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);await Input.dispatchMouseEvent({type:'mouseMoved',...at});await waitFor(`document.querySelector('#chat-ref-preview .ref-preview-title')?.textContent===${JSON.stringify(longTitle)}`,'hovering the task link shows the card with the complete title',15000);await Input.dispatchMouseEvent({type:'mouseMoved',x:1,y:899});await waitFor(`!document.querySelector('#chat-ref-preview')`,'the card closes when the pointer leaves',8000);}
    if(width===390){const sel=await ev(`(()=>{const b=document.querySelector('.nl-phone-select');if(!b||!b.getClientRects().length)return null;const p=document.createElement('i');p.style.color='var(--link-text)';document.body.append(p);const want=getComputedStyle(p).color;p.remove();return {got:getComputedStyle(b).color,want};})()`);if(sel)assert.equal(sel.got,sel.want,width+' '+theme+': the header Select is blue link text (mock v4): '+JSON.stringify(sel));}
    assert.ok(geometry.contextHeight<=Math.max(geometry.lineHeight,22)+1&&/^task #\d+$/.test(geometry.text),width+' '+theme+': the context is one line and the task link says only "task #N" (task #22609): '+JSON.stringify(geometry));
    await shot('subjects-long-'+width+'-'+theme);
   }
   if(theme==='light'&&width!==800)await shot('subjects-'+width);
   if(mobile&&(width<=760||height<=500)){ // a short landscape phone is phone layout too: Open goal is in its row menu (#23846) // a phone's question row (v19): the task link stays a link in the meta line; it is a 44 px target there, and a tap on the row's words still opens the question
    const t=await ev(`(()=>{const a=document.querySelector(${JSON.stringify(TASK)});const r=a.getBoundingClientRect();return {drawn:a.getClientRects().length>0,h:Math.round(r.height),w:Math.round(r.width)};})()`);
    if(t.drawn&&!(t.h>=44||await ev(`(()=>{const a=document.querySelector(${JSON.stringify(TASK)});const r=a.getBoundingClientRect(),x=r.left+r.width/2;for(const dy of [-20,20]){const hit=document.elementFromPoint(x,r.top+r.height/2+dy);if(!hit||!(hit===a||a.contains(hit)))return false;}return true;})()`)))failures.push(width+' '+theme+': the phone task link is a 44 px target: '+JSON.stringify(t));
    await ev(`document.querySelector(${JSON.stringify(TASK)}).click();true`);
    await waitFor(`location.pathname===${JSON.stringify('/inbox/tasks/'+board+'/'+task)} && document.querySelector('#team-task-title')?.textContent.includes(${JSON.stringify(longTitle)})`,'phone task link opens its actual task',15000);
    assert.deepEqual(await ev('window.__subjectWrites'),[],'phone task link does not answer or mark the question');
    await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
    await waitFor(`!!document.querySelector(${JSON.stringify(TASK)})`,'phone row returns after task navigation');
    await ev(`document.querySelector(${JSON.stringify(ROW+' .nl-title')}).click();true`);await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`,'a phone row still opens the question');await ev(`document.querySelector('dialog.inbox-ask-dialog .inbox-ask-buttons .btn').click();true`);
    continue;
   }
   const links=await ev(`[document.querySelector(${JSON.stringify(TASK)}),${OPEN_GOAL('Actual subject goal')}].filter(Boolean).map(a=>({text:a.textContent.trim(),href:a.getAttribute('href'),height:a.getBoundingClientRect().height,width:a.getBoundingClientRect().width,name:a.getAttribute('aria-label')||a.textContent.trim()}))`);
   if(links.length!==2){failures.push(width+' '+theme+': expected the task link and the goal heading\'s Open goal, got '+JSON.stringify(links));continue;}
   assert.ok(links[0].text===`task #${task}`&&links[0].name.includes(longTitle)&&links[0].href===`/inbox/tasks/${board}/${task}`&&links.every(a=>a.name),JSON.stringify(links));
   assert.ok(await ev(`[...document.querySelectorAll('#group-table-view .nl-group-head')].some(h=>h.querySelector('.nl-title')?.textContent.trim()==='Actual subject goal'&&!!document.getElementById(h.querySelector('.nl-group-toggle')?.getAttribute('aria-controls'))?.contains(document.querySelector(${JSON.stringify(ROW)})))`),'the question is in its goal head\'s fold');
   const visuals=await ev(`(()=>{const a=document.querySelector(${JSON.stringify(TASK)}),row=a.closest('.nl-row');const rgb=s=>{const c=document.createElement('canvas').getContext('2d');c.fillStyle=s;c.fillRect(0,0,1,1);const a=[...c.getImageData(0,0,1,1).data];return [a[0],a[1],a[2],a[3]/255];};const lum=c=>c.slice(0,3).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0);let n=a,layers=[];while(n){layers.push(rgb(getComputedStyle(n).backgroundColor));n=n.parentElement;}let bg=[255,255,255];for(const c of layers.reverse()){const alpha=c[3]??1;bg=bg.map((v,i)=>c[i]*alpha+v*(1-alpha));}const f=lum(rgb(getComputedStyle(a).color)),b=lum(bg);return {contrast:(Math.max(f,b)+.05)/(Math.min(f,b)+.05),underline:getComputedStyle(a).textDecorationLine,read:row.classList.contains('nl-read')};})()`);
   assert.ok(visuals.contrast>=4.5,JSON.stringify(visuals));
   for(const kind of ['goal','task']){
    const id=kind==='goal'?goal:task;
    if(kind==='task'){
     await ev(`document.querySelector(${JSON.stringify(TASK)}).focus();true`);
     await ev(`window.__focusedSubject=document.activeElement;import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.filterInbox('Please')).then(()=>true)`);
     await ev(require('./helpers/wait').framesJs(2));
     assert.equal(await ev(`document.activeElement===document.querySelector(${JSON.stringify(TASK)})`),true,'a focused Task link survives the Inbox redraw before Enter');
     await Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    }else{ // #23399: the title expands; the separate context link opens the goal. Use a real pointer click.
     const h=await ev(`(()=>{const r=${OPEN_GOAL('Actual subject goal')}.closest('.nl-group-head').querySelector('.nl-title').getBoundingClientRect();return {x:r.left+8,y:r.top+r.height/2};})()`);await Input.dispatchMouseEvent({type:'mouseMoved',...h});await ev(require('./helpers/wait').framesJs(2));
     const p=await ev(`(()=>{const a=${OPEN_GOAL('Actual subject goal')},r=a.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);await Input.dispatchMouseEvent({type:'mouseMoved',...p});await ev(require('./helpers/wait').framesJs(2));await Input.dispatchMouseEvent({type:'mousePressed',...p,button:'left',clickCount:1});await Input.dispatchMouseEvent({type:'mouseReleased',...p,button:'left',clickCount:1});}
    try { await waitFor(`location.pathname===${JSON.stringify('/inbox/'+kind+'s/'+board+'/'+id)}`,'the '+kind+' in the Inbox URL'); } catch(e) { console.error('SUBJECT_TARGET',width,theme,kind,await ev(`(()=>{const a=${OPEN_GOAL('Actual subject goal')},r=a?.getBoundingClientRect();return {path:location.pathname,html:a?.outerHTML,rect:r&&{x:r.x,y:r.y,w:r.width,h:r.height},hit:r&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.outerHTML}})()`));throw e; }
    await waitFor(kind==='goal'?`document.querySelector('#goals-detail-title')?.textContent==='Actual subject goal'`:`document.querySelector('#team-task-title')?.textContent.includes(${JSON.stringify(longTitle)})`,'actual '+kind+' content',15000);
    assert.equal(await ev(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`),false,'link does not open question');
    assert.deepEqual(await ev('window.__subjectWrites'),[],'link performs no read/answer mutation');
    await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);await waitFor(`!!document.querySelector(${JSON.stringify(TASK)})`,'row returns');await ev(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.filterInbox('')).then(()=>true)`);
   }
   await ev(`document.querySelector(${JSON.stringify(ROW+' .nl-title')}).click();true`);await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`,'rest of row still opens question');await ev(`document.querySelector('dialog.inbox-ask-dialog .inbox-ask-buttons .btn').click();true`);
  }
  assert.equal((await api('POST',`/api/board/${remoteBoard}/subscribe`,{subscriber_id:'remote-orch',job_title:'Orchestrator',session_name:remoteBoard})).status,200);
  const rg=await api('POST',`/api/board/${remoteBoard}/goals`,{subscriber_id:'Operator',title:'Remote source goal',outcome:'Source retained',done_when:'Right source'});assert.equal(rg.status,201);remoteGoal=rg.data.id;
  const rt=await api('POST',`/api/board/${remoteBoard}/tasks`,{created_by:'remote-orch',title:'Remote source task',body:'This is the remote dataset',goal_id:remoteGoal});assert.equal(rt.status,201);remoteTask=rt.data.id;
  await setupHubWorld({client,Page,Emulation,width:1280,height:900,mobile:false,inbox:'native',needs:true,hubPages:true});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});await load();
   await ev(`(()=>{window.__sourceReads=[];window.__subjectWrites=[];const old=window.fetch.bind(window);window.fetch=(u,o={})=>{const p=new URL(String(u),location.href);if(p.pathname.endsWith('/api/operator-asks'))return Promise.resolve(new Response(JSON.stringify(p.pathname.includes('/remote/m1/')?[{board:${JSON.stringify(board)},board_label:'Source team',kind:'ask',id:442,asker:'Remote orchestrator',goal_id:${remoteGoal},goal_title:'Remote source goal',task_id:${remoteTask},task_title:'Remote source task',text:'@Operator Keep the computer with each reference.',at:new Date().toISOString()}]:[]),{headers:{'Content-Type':'application/json'}}));if(o.method&&o.method!=='GET'&&p.pathname!=='/api/tracking/event')window.__subjectWrites.push({path:p.pathname,method:o.method});const prefix='/api/remote/m1/api/board/'+${JSON.stringify(board)};if(p.pathname.startsWith(prefix)){window.__sourceReads.push(p.pathname);return window.__subjectDirectFetch('/api/board/'+${JSON.stringify(remoteBoard)}+p.pathname.slice(prefix.length)+p.search,o);}return old(u,o);};return true;})()`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);await waitFor(`!!document.querySelector(${JSON.stringify(TASK)})&&!!(${OPEN_GOAL('Remote source goal')}||document.querySelector('#group-table-view .nl-group-head .ir-more'))`,'remote subject links');
   if(width<=760)continue; // the phone's links are the same nodes, checked locally above
   for(const kind of ['goal','task']){
    const id=kind==='goal'?remoteGoal:remoteTask;
    if(kind==='task')assert.ok(/m1/.test(await ev(`document.querySelector(${JSON.stringify(TASK)}).getAttribute('href')`)),'the task link names its computer: '+await ev(`document.querySelector(${JSON.stringify(TASK)}).getAttribute('href')`));
    await ev(kind==='task'?`document.querySelector(${JSON.stringify(TASK)}).click();true`:`(${OPEN_GOAL('Remote source goal')}).click();true`);
    await waitFor(kind==='goal'?`document.querySelector('#goals-detail-title')?.textContent==='Remote source goal'`:`document.querySelector('#team-task-title')?.textContent.includes('Remote source task')`,'real source-scoped '+kind,15000);
    assert.ok(await ev(`window.__sourceReads.some(p=>p.endsWith('/${kind}s/${id}'))`),'computer carried to target API');assert.equal(await ev(`!!document.querySelector('dialog.inbox-ask-dialog')`),false);assert.deepEqual(await ev('window.__subjectWrites'),[]);
    await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);await waitFor(`!!document.querySelector(${JSON.stringify(TASK)})`,'remote row returns');
   }
  }
  assert.deepEqual(failures,[],'linked subjects on every layout/theme');
  console.log('PASS independent subject links: real team goal/task, keyboard, row isolation, phone targets and both themes');
 }finally{await removeBoards(ev,[board,remoteBoard]).catch(()=>{});await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
