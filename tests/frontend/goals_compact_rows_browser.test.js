// Approved Goals list v5 (#23923): fixed desktop columns, thin compact rows,
// phone title/status lines, shared task/file navigation and accessible expansion.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { assertGoalColumns } = require('./helpers/goals_compact_assert');
const { swapTheme } = require('./helpers/theme');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const shot = async (name, clip) => { if (!process.env.CORAL_SCREENSHOT_DIR) return; fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true}); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/${name}.png`,Buffer.from((await Page.captureScreenshot({format:'png',captureBeyondViewport:true,...(clip?{clip}:{})})).data,'base64')); };
 try {
  await Page.enable();
  if (process.env.CORAL_GOALS_MOCK) {
   await Page.navigate({url:'about:blank'}); await Page.loadEventFired(); const {frameTree} = await Page.getFrameTree();
   await Page.setDocumentContent({frameId:frameTree.frame.id,html:fs.readFileSync(process.env.CORAL_GOALS_MOCK,'utf8')});
   await ev('document.fonts.ready.then(()=>true)');
   for (const [kind,selector] of [['desktop','.pair .frame.d'],['phone','.pair .frame.p']]) { const clip=await ev(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return{x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height,scale:1};})()`);await shot('mock-'+kind,clip); }
  }
  await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for (const [width,height,mobile] of [[1280,1000,false],[390,1100,true]]) {
   await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile}); await Emulation.setTouchEmulationEnabled({enabled:mobile});
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
   await ev(`(async()=>{document.documentElement.dataset.rowSize='compact';
    const ago=d=>new Date(Date.now()-d*86400000).toISOString(), team='compact-fixture', titles=['Review sets let the person review a goal’s documents together','Live links show one team’s work without a sign-in','A reliable resource queue spreads tests across computers','Team settings explain the current working mode','Tasks keep their original author during review','A new goal tells the right Orchestrator','All previews use one safe file renderer','Windows updates preserve the person’s work','Several people work through a verified Hub','Search finds board posts, tasks and earlier work','Reminders reach the right agent once','A public live link shows one team’s current work'];
    const goals=titles.map((title,i)=>({id:359+i,board_id:team,title,state:i===2?'blocked':'active',blocked_on:i===2?'QA':'',done_when:'The goal’s files can be reviewed together and each decision stays with its version.',created_at:ago(i+1),updated_at:ago(i/10),rollup:{done:1,active:1,blocked:0,queued:1},new_comments:i===0?2:0}));
    const file={id:'a'.repeat(64),name:'review-set-layout.html',media_type:'text/html',uri:'coral://artifacts/'+'a'.repeat(64),tags:['for review'],task_id:91,goal_id:359,review_question:'Does this layout work on the phone?',version:3,created_at:ago(.1)};
    window.__compactGoals=goals;window.__compactEmpty=false;
    const real=window.fetch.bind(window),json=x=>Promise.resolve(new Response(JSON.stringify(x),{status:200,headers:{'Content-Type':'application/json'}}));
    window.fetch=(url,opts)=>{const u=new URL(String(url),location.href);if(u.pathname==='/api/board/'+team+'/goals/480'&&opts?.method==='PATCH'){window.__compactStarted=JSON.parse(opts.body);return json({goal:{id:480,state:'active'},backlog:{owners:[],unassigned:2}});}if(u.pathname==='/api/goals'){const rows=window.__compactEmpty?[]:goals,closed=/done|dropped/.test(u.searchParams.get('state')||'');return json({goals:closed?[]:rows,state_counts:{active:rows.length?11:0,blocked:rows.length?1:0,proposed:0,done:0,dropped:0},next_cursor:''});}if(u.pathname==='/api/board/projects')return json([{project:team}]);if(u.pathname==='/api/board/'+team+'/goals/359')return json({goal:goals[0]});if(u.pathname==='/api/board/'+team+'/tasks')return json({tasks:u.searchParams.get('goal')==='480'?[{id:93,title:'Held task with an assigned agent',status:'pending',assigned_to:'Frontend Dev'},{id:94,title:'Held task with no agent yet',status:'pending'}]:u.searchParams.get('goal')==='359'?[{id:91,title:'Build the compact review list',status:'in_progress',assigned_to:'Frontend Dev',updated_at:ago(.1)},{id:92,title:'Review keyboard navigation',status:'completed',assigned_to:'QA',updated_at:ago(.2)}]:[],next_cursor:''});if(u.pathname==='/api/board/'+team+'/artifacts')return json({artifacts:u.searchParams.get('goal')==='359'?[file]:[],next_cursor:''});if(u.pathname==='/api/operator-asks')return json({asks:[],next_cursor:''});return real(url,opts);};
    const host=document.createElement('main');host.id='compact-scene';host.style.cssText='position:fixed;inset:0;overflow:auto;background:var(--bg-primary);padding:16px;z-index:500';document.body.append(host);
    const {goalTracker}=await import((window.__coralStatic||'/static/')+'goal_decisions.js');window.__compactCalls=[];
    const root=goalTracker({goals,teamOf:()=>team,openGoal:g=>window.__compactCalls.push('goal:'+g.id),openTeam:()=>{},openFile:(g,f)=>window.__compactCalls.push('file:'+f.id),questions:()=>[]});host.append(root);return true;
   })()`);
   assert.equal(await ev(`[...document.querySelectorAll('#compact-scene .goal-decision-head')].every(h=>h.getAttribute('aria-expanded')==='false')`),true,'goals default collapsed on open (#30575)');
   await ev(`document.querySelector('#compact-scene .goal-decision-head').click();true`);
   await waitFor(`document.querySelectorAll('#compact-scene .gl-task').length===2 && document.querySelector('#compact-scene .gl-subject')`, 'expanded fixture reads its tasks and file');
   await ev('document.fonts.ready.then(()=>true)'); await ev(framesJs(3));
   await shot('goals-'+width);
   if(process.env.CORAL_GOALS_CAPTURE_ONLY) continue;
   assert.equal(await ev(`document.querySelectorAll('#compact-scene .ir-mode-head .ir-head-text').length`),7,'seven approved columns');
   const g=await ev(`(()=>{const head=document.querySelector('#compact-scene .goal-decision-head'),task=document.querySelector('#compact-scene .gl-task'),file=document.querySelector('#compact-scene .gl-subject'),r=e=>e.getBoundingClientRect();return{height:r(head).height,taskHeight:r(task).height,fileHeight:r(file).height,overflow:document.querySelector('#compact-scene').scrollWidth>document.querySelector('#compact-scene').clientWidth,number:head.querySelector('.ir-id .ir-mode-compact-text')?.textContent,foldVisible:!!head.querySelector('.ir-fold').getClientRects().length,age:head.querySelector('.ir-col[data-col=age]')?.textContent};})()`);
   assert.equal(g.number,undefined,'no goal number beside the title, as a Needs you goal head (task #24522 replaces mock v5)'); assert.equal(g.foldVisible,false,'no chevron in approved list'); assert.equal(g.overflow,false,'no horizontal overflow');
   if(!mobile){assert.ok(g.height>=38&&g.height<=40,'38px goal row '+JSON.stringify(g));assert.ok(g.taskHeight>=38&&g.taskHeight<=40&&g.fileHeight>=38&&g.fileHeight<=40,'shared 38px child rows '+JSON.stringify(g));assert.ok(g.age,'age is populated');assert.equal(await ev(`document.querySelector('.gl-task .ir-agent').getAttribute('aria-label')`),'Open Frontend Dev','Team column names the assigned agent');assert.ok(await ev(`(()=>{const b=getComputedStyle(document.querySelector('.ir-row.ir-mode-row .ir-prog'),'::before');return b.backgroundImage!=='none'&&parseFloat(b.width)>0;})()`),'shared task progress bar is visible');
    const cols=await ev(`[...document.querySelectorAll('#compact-scene .ir-row.ir-mode-row')].slice(0,3).map(r=>r.querySelector('.ir-status').getBoundingClientRect().left)`); assert.ok(Math.max(...cols)-Math.min(...cols)<=1,'status column aligns across goal task file');
   }else {assert.ok(g.height>=52,'phone row touch target');assert.equal(await ev(`getComputedStyle(document.querySelector('.ir-mode-head')).display`),'none','phone drops column headers');assert.ok(await ev(`document.querySelector('.goal-decision-head .ir-team').textContent.includes('compact-fixture')`),'phone carries team and status line');}
   await ev(`document.querySelector('#compact-scene .gl-subject .ir-name').click();true`); assert.equal(await ev('window.__compactCalls.at(-1)'),'file:'+'a'.repeat(64),'Review retains file identity');
   await ev(`document.querySelector('#compact-scene .goal-decision-head .ir-name').click();true`); assert.equal(await ev('window.__compactCalls.at(-1)'),'goal:359','title opens goal page');
   await ev(`document.querySelector('#compact-scene .goal-decision-head').click();true`);assert.equal(await ev(`document.querySelector('#compact-scene .goal-decision-head').getAttribute('aria-expanded')`),'false','row click collapses');
   await ev(`document.querySelector('#compact-scene .goal-decision-head').focus();true`);await client.Input.dispatchKeyEvent({type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await client.Input.dispatchKeyEvent({type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});assert.equal(await ev(`document.querySelector('#compact-scene .goal-decision-head').getAttribute('aria-expanded')`),'true','keyboard expands without chevron');
   await ev(`[...document.querySelectorAll('#compact-scene .goal-decision-head[aria-expanded=true]')].forEach(r=>r.click());true`);await shot('collapsed-'+width);
   await ev(`import((window.__coralStatic||'/static/')+'goal_decisions.js').then(({goalTracker})=>{document.querySelector('#compact-scene').replaceChildren(goalTracker({goals:[],teamOf:()=>'',openGoal:()=>{},openTeam:()=>{},openFile:()=>{},newGoal:()=>window.__compactCalls.push('new')}));return true;})`);await shot('empty-'+width);assert.ok(await ev(`document.querySelector('#compact-scene .empty-state').textContent.includes('No goals yet.')`),'empty state explains goals');await ev(`document.querySelector('#compact-scene .empty-state button').click();true`);assert.equal(await ev('window.__compactCalls.at(-1)'),'new','empty New goal reuses create flow');
   const centered=await ev(`(()=>{const b=document.querySelector('#compact-scene .empty-state button').getBoundingClientRect(),r=document.querySelector('#compact-scene .empty-state').getBoundingClientRect();return Math.abs((b.left+b.right-r.left-r.right)/2)<1})()`);assert.ok(centered,'empty action is centered as in mock');
   await ev(`import((window.__coralStatic||'/static/')+'goal_decisions.js').then(({goalTracker})=>{const goal={...window.__compactGoals[0],id:480,title:'Work kept in the backlog until it is started',state:'proposed',rollup:{queued:2,done:0}};document.querySelector('#compact-scene').replaceChildren(goalTracker({goals:[goal],teamOf:()=>goal.board_id,openGoal:()=>{},openTeam:()=>{},openFile:()=>{}}));return true;})`);
   assert.equal(await ev(`document.querySelector('#compact-scene .goal-decision-head').getAttribute('aria-expanded')`),'false','backlog goal defaults collapsed on open (#30575)');
   await ev(`document.querySelector('#compact-scene .goal-decision-head').click();true`);
   await waitFor(`document.querySelectorAll('#compact-scene .gl-held').length===2`,'backlog tasks remain held');
   assert.ok(await ev(`document.querySelector('#compact-scene .goal-decision-head').getAttribute('aria-label').includes('Backlog')`),'accessible goal state says Backlog');
   assert.equal(await ev(`document.querySelector('#compact-scene .goal-held-count').textContent`),'2 held','Tasks column shows held count');
   assert.ok(await ev(`getComputedStyle(document.querySelector('#compact-scene .goal-held-count'),'::before').display==='none'`),'held count has no completion bar');
   assert.ok(await ev(`[...document.querySelectorAll('#compact-scene .gl-held')].every(r=>r.textContent.includes('Waits for start'))`),'held task status is explicit');
   assert.ok(await ev(`document.querySelector('#compact-scene .gl-held:last-child').textContent.includes('No one yet')`),'unassigned held task keeps its ownership label');
   if(mobile) { assert.ok(await ev(`document.querySelector('#compact-scene .ir-mode-details').textContent.includes('2 held')`),'phone metadata says held'); }
   await ev(`document.querySelector('#compact-scene .goal-decision-head .ir-name').focus();true`);assert.ok(await ev(`document.querySelector('#compact-scene ${mobile?'.goal-start-inline':'.ir-actions [data-ir-ctl="act:0"]'}').getClientRects().length>0`),'Start shortcut is visible in its layout');assert.ok(await ev(`getComputedStyle(document.querySelector('#compact-scene .goal-backlog-row .ir-kind-goal path')).fill==='none'`),'backlog flag is an outline');await shot('backlog-'+width);
   await ev(`document.querySelector('#compact-scene ${mobile?'.goal-start-inline':'.ir-actions [data-ir-ctl="act:0"]'}').click();true`);
   await waitFor(`window.__compactStarted?.state==='active'`,'Start goal sends the intended state transition');
   assert.equal(await ev(`!!document.querySelector('dialog[open]')`),false,'Start goal needs one click');
   await ev(`(async()=>{document.documentElement.dataset.rowSize='compact';document.querySelector('#compact-scene').remove();window.switchNavTab('hub-inbox');await import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('goals'));const f=await import((window.__coralStatic||'/static/')+'goals_feed.js');f.publishGoalsBrief({'compact-fixture':{seq:901,open:12}});return true;})()`);
   await waitFor(`document.querySelectorAll('#group-table-view .ir-row.ir-mode-row').length>=11`,'real Goals folder mounts compact rows',20000);
   await assertGoalColumns(ev,'#group-table-view',width);
   const fit=await ev(`(()=>{const host=document.querySelector('#group-table-view'),head=host.querySelector('.goal-decision-head'),name=head.querySelector('.ir-name'),bar=host.querySelector('.gc-toolbar'),grid=host.querySelector('.ir-mode-head'),box=e=>e.getBoundingClientRect(),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');ctx.font=getComputedStyle(name).font;return{goal:parseFloat(getComputedStyle(head).gridTemplateColumns),title:box(name).width,forty:ctx.measureText(name.textContent.slice(0,40)).width,toolbar:box(bar).height,before:box(grid).top-box(bar).top,chips:bar.querySelectorAll('.gc-states button').length,search:[...bar.querySelectorAll('input[type=search]')].some(i=>!i.closest('.list-bar-menu'))};})()`);
   console.log('actual Inbox fit',width,JSON.stringify(fit));
   assert.ok(fit.chips>=5&&fit.search,'state chips plus the search on the row, not behind Filters (task #26570)');
   assert.ok(fit.toolbar<=60,'one compact toolbar row '+JSON.stringify(fit));
   if(mobile)assert.ok(await ev(`[...document.querySelectorAll('.goal-section-note')].every(n=>!n.checkVisibility())`),'phone hides the section explanation');
   if(!mobile){assert.ok(fit.title>=300,'approved mock column widths leave at least 300px for the Goal title '+JSON.stringify(fit));assert.ok(fit.title>=fit.forty,'at least forty title characters fit '+JSON.stringify(fit));assert.ok(fit.before<=60,'no old summary gap '+JSON.stringify(fit));}
   await ev(`document.querySelectorAll('.toast .toast-close,.toast [aria-label=Close]').forEach(b=>b.click());true`);
   await shot('page-'+width);
   assert.ok(await ev(`(()=>{const q=document.querySelector('.gc-toolbar .list-bar-search-row input[type=search]');return !!q&&!document.querySelector('.gc-toolbar .list-bar-menu input[type=search]')&&(${mobile}||q.getClientRects().length>0);})()`),'the search is on the row with Filters closed, not inside Filters (task #26570)');
   if(!mobile&&width===1280){ // 175% text at 1280 (task #24032 after #24002): the narrow-list rule stays off, so Status, Tasks and the rest stay in the 54rem table that scrolls, not a GOAL column alone
    await ev(`window.__coralTextSize.set(175);true`);await waitFor(`document.querySelector('#group-table-view .goal-decision-list-rows').getBoundingClientRect().width>=54*parseFloat(getComputedStyle(document.documentElement).fontSize)`,'175% text and its stylesheet are applied');await ev(framesJs(3));
    const big=await ev(`(()=>{const g=document.querySelector('#group-table-view .ir-mode-head'),rem=parseFloat(getComputedStyle(document.documentElement).fontSize);const c=g.closest('.goal-decision-tracker');return{list:c.getBoundingClientRect().width,listFont:parseFloat(getComputedStyle(c).fontSize),cols:[...g.children].filter(c=>getComputedStyle(c).display!=='none'&&c.getBoundingClientRect().width>0).map(c=>c.textContent.trim()),w:g.closest('.goal-decision-list-rows').getBoundingClientRect().width,min:54*rem};})()`);
    await ev(`window.__coralTextSize.set(100);true`);await ev(framesJs(3));
    assert.ok(big.cols.length>=7&&big.w>=big.min-1,'175% at 1280: every Goals column stays in the 54rem table '+JSON.stringify(big));
   }
   await swapTheme(ev,'light');await ev(framesJs(3));await assertGoalColumns(ev,'#group-table-view',width);await shot('page-light-'+width);await swapTheme(ev,'dark');
   await ev(`import((window.__coralStatic||'/static/')+'goals_feed.js').then(f=>{window.__compactEmpty=true;f.publishGoalsBrief({'compact-fixture':{seq:902,open:0}});return true;})`);
   await waitFor(`!!document.querySelector('#group-table-view .goal-decision-tracker .empty-state')`,'real folder retains header and empty action',20000);await shot('page-empty-'+width);

  }
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
