// #22807: approved task/goal hover card and phone sheet; real delegated chat links.
const assert = require('node:assert/strict');
const approvedDesktop = require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures/chat_ref_approved_desktop.html'), 'utf8');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect(), shot=sceneShots(Page);
 const edgeShots=async(name,width)=>{for(const theme of ['dark','light']){await ev(`document.documentElement.dataset.theme='${theme}';true`);await shot(`chat-ref-${name}-${width}-${theme}`);}};
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(async()=>{const real=fetch;window.__previewReads=[];window.fetch=(url,opts)=>{const u=new URL(String(url),location.href);const json=(d,status=200)=>Promise.resolve(new Response(JSON.stringify(d),{status,headers:{'Content-Type':'application/json'}}));if(u.pathname.includes('/api/board/preview-team/')){window.__previewReads.push(u.pathname);if(u.pathname.endsWith('/tasks/99999'))return json({},404);if(u.pathname.endsWith('/tasks/22679'))return new Promise(resolve=>{window.__releasePreview=()=>resolve(new Response(JSON.stringify({id:22679,title:'Late response must stay closed',board_id:'preview-team'}),{headers:{'Content-Type':'application/json'}}));});if(u.pathname.endsWith('/tasks/22730'))return json({id:22730,board_id:'preview-team',title:'Completed task without notes',status:'completed',priority:'medium',assigned_to:'Frontend Dev 3',updated_at:new Date(Date.now()-2*3600000).toISOString(),verification:{state:'verified'},body:'First body lines without notes.'});if(u.pathname.endsWith('/messages/all')&&u.searchParams.get('task_id')==='22730')return json([]);if(u.pathname.endsWith('/messages/all'))return json([{id:1,content:'Round 1 approved by Reviewer 2; waiting on UI/UX and the Operator’s Needs you item before this lands.',created_at:new Date(Date.now()-12*60000).toISOString()}]);if(u.pathname.endsWith('/goals/301'))return json({id:301,title:'Coral Live: a public, read-only live link',state:'active',done_when:'Shows the team roster within thirty seconds.',rollup:{done:4,active:5}});return json({id:22678,board_id:'preview-team',title:'Mock: Saved page rows',status:'review_pending',priority:'high',assigned_to:'UI/UX',goal_id:304,goal_title:'Spend by account',body:'First body lines without notes.',updated_at:new Date(Date.now()-12*60000).toISOString(),workflow:{review_rounds:[{reviewers:[{state:'approved'},{state:'pending'},{state:'pending'}]}]}});}return real(url,opts);};const root=document.createElement('div');root.id='preview-scene';root.style.cssText='position:fixed;inset:0;padding:30px;z-index:100;background:var(--bg-primary);overflow:auto';root.textContent='One reviewer approved task #22678 for goal #301; task #99999 is unavailable. task #22730 is complete; task #22679 is loading.';document.body.append(root);(await import((window.__coralStatic||'/static/')+'chat_task_refs.js')).linkTaskRefs(root,'preview-team','local');return true;})()`);
   const link=`document.querySelector('#preview-scene [data-id="22678"]')`;
   if(width===1280)await ev(`${link}.focus();window.__previewStart=performance.now();true`);else await ev(`${link}.click();true`);
   await waitFor(`!!document.querySelector('.ref-preview')`,'preview opens from actual link');
   if(width===1280)assert.ok(await ev(`performance.now()-window.__previewStart>=350`),'focus opens after the400ms delay');
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('Mock: Saved page rows')`,'task data rendered');
   assert.ok(await ev(`(()=>{const c=document.querySelector('.ref-preview');return /In review/.test(c.textContent)&&/High/.test(c.textContent)&&/UI\\/UX/.test(c.textContent)&&/1 of 3 approved/.test(c.textContent)&&c.querySelector('.ref-preview-open')&&c.querySelector('.ref-preview-copy');})()`),'same task fields, review counts and actions');
   assert.ok(await ev(`!location.href.includes('22678')`),'opening preview does not navigate');
   await ev(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__previewCopied=text;}}});document.querySelector('.ref-preview-copy').click();true`);
   await waitFor(`!!window.__previewCopied`,'Copy link writes canonical destination');assert.equal(await ev(`window.__previewCopied`),BASE+'/inbox/tasks/preview-team/22678','Copy link matches the existing navigation target');
   if(width===390)assert.ok(await ev(`[...document.querySelectorAll('.ref-preview-buttons button')].every(b=>b.getBoundingClientRect().height>=44)`),'phone actions have44px targets');
   assert.equal(await ev(`getComputedStyle(document.querySelector('.ref-preview-pill')).borderRadius`),'999px','approved mock pill radius');
   if(width===390){assert.equal(await ev(`getComputedStyle(document.querySelector('.ref-preview-sheet')).borderTopLeftRadius`),'16px','approved mock sheet radius');assert.equal(await ev(`getComputedStyle(document.querySelector('.ref-preview-grab')).borderRadius`),'2px','approved mock grab radius');}

   const approved = width===1280 ? await ev(`(async()=>{const f=document.createElement('iframe');f.style.cssText='position:fixed;left:-10000px;width:1280px;height:900px';f.srcdoc=${JSON.stringify(approvedDesktop)};const loaded=new Promise(resolve=>f.onload=resolve);document.body.append(f);await loaded;const d=f.contentDocument,c=d.querySelector('.card'),r=c.getBoundingClientRect(),box=s=>{const b=c.querySelector(s).getBoundingClientRect();return{top:b.top-r.top,h:b.height}};const result={card:r.height,avatar:box('.av'),open:box('.btn:not(.sec)'),copy:box('.btn.sec')};f.remove();return result;})()`) : null;
   if(approved)console.log('approved mock geometry',JSON.stringify(approved));
   for(const theme of ['dark','light']) {await ev(`document.documentElement.dataset.theme='${theme}';true`);
    const geometry=await ev(`(()=>{const c=document.querySelector('.ref-preview'),r=c.getBoundingClientRect(),p=s=>{const b=c.querySelector(s).getBoundingClientRect();return {top:b.top-r.top,h:b.height};};return {card:r.height,title:p('.ref-preview-title'),number:p('.ref-preview-number'),meta:p('.ref-preview-meta'),avatar:p('.ref-preview-avatar'),goal:p('.ref-preview-goal'),note:p('.ref-preview-note'),open:p('.ref-preview-open'),copy:p('.ref-preview-copy'),footer:c.querySelector('.ref-preview-footer').textContent};})()`);
    console.log('preview geometry',width,theme,JSON.stringify(geometry));
    const near=(actual,expected,label)=>assert.ok(Math.abs(actual-expected)<.05,`${width} ${theme} ${label}: ${actual} vs approved ${expected}`);
    if(width===1280){near(geometry.goal.top,65.125,'goal top');near(geometry.note.top,90.515625,'note top');near(geometry.card,approved.card,'card height');near(geometry.avatar.top,approved.avatar.top,'avatar baseline');near(geometry.open.h,approved.open.h,'primary height');near(geometry.copy.h,approved.copy.h,'secondary height');near(geometry.open.top-geometry.copy.top,1,'primary centered');}
    else{near(geometry.title.h,20.296875,'phone title');near(geometry.number.h,20.296875,'phone number');near(geometry.meta.top,51.296875,'phone meta top');assert.match(geometry.footer,/Changed .* · review 1 of 3 approved/,'phone review wording');}
    await shot(`chat-ref-preview-${width}-${theme}`);assert.ok(await ev(`(()=>{const r=document.querySelector('.ref-preview').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1;})()`),'card fits '+width+' '+theme);}
   if(width===1280){for(const type of ['keyDown','keyUp'])await client.Input.dispatchKeyEvent({type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9});assert.ok(await ev(`document.querySelector('.ref-preview').contains(document.activeElement)`),'Tab enters interactive preview controls');}
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await waitFor(`!document.querySelector('.ref-preview')`,'Escape closes preview');
   if(width===1280)assert.ok(await ev(`document.activeElement===${link}`),'Escape preserves link focus');
   if(width===1280){await ev(`window.__escapeTime=performance.now();true`);await waitFor(`performance.now()-window.__escapeTime>450`,'restored focus dwell elapsed');assert.ok(await ev(`!document.querySelector('.ref-preview')`),'focus restoration does not reopen card');}
   await ev(`document.querySelector('#preview-scene [data-id="301"]').${width===390?'click':'focus'}();true`);
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('4 of 9 tasks done')`,'goal rollup');
   assert.ok(await ev(`!document.querySelector('.ref-preview-copy')&&document.querySelector('.ref-preview-open').textContent==='Open goal'`),'goal has only Open goal');
   await edgeShots('goal',width);
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await ev(`document.querySelector('#preview-scene [data-id="99999"]').${width===390?'click':'focus'}();true`);
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('This task is unavailable.')`,'unavailable state');
   await edgeShots('unavailable',width);
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await ev(`document.querySelector('#preview-scene [data-id="22730"]').${width===390?'click':'focus'}();true`);
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('Completed task without notes')`,'completed no-note task');
   assert.ok(await ev(`(()=>{const t=document.querySelector('.ref-preview').textContent;return t.includes('Completed')&&t.includes('Body')&&t.includes('First body lines without notes.');})()`),'completed state and body fallback');
   assert.ok(await ev(`!document.querySelector('.ref-preview-copy')`),'completed edge matches the mock Open-only action');
   await edgeShots('completed',width);
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await ev(`document.querySelector('#preview-scene [data-id="22679"]').${width===390?'click':'focus'}();true`);
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('Loading…')`,'number and loading state before response');
   assert.ok(await ev(`document.querySelector('.ref-preview').textContent.includes('task #22679')`),'loading keeps number');
   await edgeShots('loading',width);
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await ev(`window.__releasePreview();true`);await ev(framesJs(4));
   assert.ok(await ev(`!document.querySelector('.ref-preview')`),'late response cannot resurrect a closed preview');
   if(width===390){
    await ev(`${link}.click();true`);await waitFor(`!!document.querySelector('.ref-preview-open')`,'sheet reopens');
    await ev(`${link}.click();true`);assert.ok(await ev(`!!document.querySelector('.ref-preview-sheet')&&!location.href.includes('22678')`),'second tap keeps sheet and never navigates');
    await ev(`history.back();true`);await waitFor(`!document.querySelector('.ref-preview')`,'Back closes sheet without navigating');
    assert.ok(await ev(`!!document.getElementById('preview-scene')`),'Back retains underlying chat');
    await ev(`${link}.click();true`);await waitFor(`!!document.querySelector('.ref-preview-open')`,'sheet for scrim');
    await ev(`document.querySelector('.ref-preview-scrim').click();true`);await waitFor(`!document.querySelector('.ref-preview')`,'scrim closes sheet');
    await ev(`${link}.click();true`);await waitFor(`!!document.querySelector('.ref-preview-open')`,'sheet for swipe');
    await ev(`(()=>{const c=document.querySelector('.ref-preview');const t=y=>new Touch({identifier:1,target:c,clientX:100,clientY:y});c.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[t(100)]}));c.dispatchEvent(new TouchEvent('touchend',{bubbles:true,changedTouches:[t(200)]}));return true;})()`);await waitFor(`!document.querySelector('.ref-preview')`,'swipe down closes sheet');
   }else{
    await ev(`${link}.blur();${link}.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,relatedTarget:document.body}));window.__hoverStarted=performance.now();true`);
    await waitFor(`!!document.querySelector('.ref-preview-open')`,'actual pointer hover opens');assert.ok(await ev(`performance.now()-window.__hoverStarted>=350`),'hover uses400ms dwell');
    await ev(`${link}.dispatchEvent(new PointerEvent('pointerout',{bubbles:true,relatedTarget:document.querySelector('.ref-preview')}));document.querySelector('.ref-preview').dispatchEvent(new PointerEvent('pointerenter'));window.__hoverLeft=performance.now();true`);
    await waitFor(`performance.now()-window.__hoverLeft>300`,'pointer bridge grace elapsed');assert.ok(await ev(`!!document.querySelector('.ref-preview')`),'moving onto card keeps it open');
    await ev(`document.querySelector('.ref-preview').dispatchEvent(new PointerEvent('pointerleave'));window.__closeStarted=performance.now();true`);await waitFor(`!document.querySelector('.ref-preview')`,'pointer leaves both link and card');assert.ok(await ev(`performance.now()-window.__closeStarted>=200`),'250ms close grace');
   }
   await ev(`(async()=>{const r=document.createElement('p');r.id='remote-preview-ref';r.textContent='task #22678';document.getElementById('preview-scene').append(r);(await import((window.__coralStatic||'/static/')+'chat_task_refs.js')).linkTaskRefs(r,'preview-team','box-2');r.querySelector('a').${width===390?'click':'focus'}();return true;})()`);
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('Mock: Saved page rows')`,'remote source preview');
   assert.ok(await ev(`window.__previewReads.includes('/api/remote/box-2/api/board/preview-team/tasks/22678')`),'read preserves the link computer and team');
   await ev(`document.querySelector('.ref-preview-copy').click();true`);await waitFor(`decodeURIComponent(window.__previewCopied||'').includes('@box-2/preview-team')`,'copy preserves remote identity');
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await ev(`(async()=>{const base=window.__coralStatic||'/static/';const g=await(await import(base+'goal_text.js')).renderGoalText('Follow task #22678 for goal #301. Bare #123 remains text.',{server:'local',team:'preview-team'});g.id='goal-page-preview-words';document.getElementById('preview-scene').append(g);const host=document.createElement('article');host.id='task-page-preview-words';document.getElementById('preview-scene').append(host);(await import(base+'team_tasks_page.js')).renderTaskPage(host,{id:22730,board_id:'preview-team',title:'Task page words',body:'Follow task #22678 for goal #301. Bare #123 remains text.',status:'completed',assigned_to:'Developer'},{project:'preview-team',onBack:()=>{},openGoal:()=>{}});return true;})()`);
   await waitFor(`document.querySelectorAll('#task-page-preview-words .team-task-md .chat-task-ref').length===2`,'task page description uses shared references');
   assert.equal(await ev(`document.querySelectorAll('#goal-page-preview-words .chat-task-ref').length`),2,'goal description uses shared references');
   assert.ok(await ev(`document.getElementById('goal-page-preview-words').textContent.includes('Bare #123 remains text.')&&!document.querySelector('#goal-page-preview-words [data-id="123"]')`),'bare page numbers remain plain');
   await ev(`document.querySelector('#goal-page-preview-words [data-id="22678"]').${width===390?'click':'focus'}();true`);
   await waitFor(`document.querySelector('.ref-preview')?.textContent.includes('Mock: Saved page rows')`,'goal page reference opens the same card');
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   if(width===1280){
    await ev(`${link}.style.cssText='position:fixed;left:80px;bottom:20px';${link}.focus();true`);await waitFor(`!!document.querySelector('.ref-preview-open')`,'preview near lower viewport edge');
    assert.ok(await ev(`document.querySelector('.ref-preview').getBoundingClientRect().bottom<${link}.getBoundingClientRect().top`),'card flips above a low link');
    await ev(`document.body.click();true`);await waitFor(`!document.querySelector('.ref-preview')`,'outside click closes');
    await ev(`${link}.blur();${link}.focus();true`);await waitFor(`!!document.querySelector('.ref-preview-open')`,'preview before chat scroll');await ev(`document.getElementById('preview-scene').dispatchEvent(new Event('scroll'));true`);await new Promise(r=>setTimeout(r,300));assert.ok(await ev(`!!document.querySelector('.ref-preview')`),'a chat scroll while focus is on the link keeps the card (task #24014)');await ev(`${link}.style.top='-200px';${link}.style.bottom='';document.getElementById('preview-scene').dispatchEvent(new Event('scroll'));true`);await waitFor(`!document.querySelector('.ref-preview')`,'a chat scroll that takes the link out of view closes the card'); // sleep-ok: the card must still be open after the 250 ms hover grace (task #24014)
   }

  }
 } finally {await client.close();}
 console.log('PASS task and goal previews: delayed keyboard focus, phone tap, fields, actions, geometry, Escape and unavailable state');
})().catch(e=>{console.error(e);process.exitCode=1;});
