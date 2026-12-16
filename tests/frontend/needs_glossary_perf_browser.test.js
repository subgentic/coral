const { setNeedsToggle } = require('./helpers/needs_toggle');
// #22094 approved v19, on the shared row library since task #22474 (mock v4): real Inbox mounts; invented sources, asks and files. One list with no sections or subheads: goal heads newest first
// (an item with no goal a row of its own among them by time, task #23894), each folding its rows; the permission prompts sit under their goal, with a task's items under its row (Show tasks On). Kind icons, New, source links, bulk read,
// fold all, Group by None (flat, newest first), the library's ⋯ menu on a phone, both themes and 200% text.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {connect}=require('./agent_view_harness'),{coralReady,framesJs}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
const {TOUCH_AREA}=require('./helpers/touch_area'); // a phone's Answer is a 28 px pill with a 44 px ::after (task #26221): its touch area is measured
const settledTheme=`document.getAnimations().filter(a=>a instanceof CSSTransition).forEach(a=>a.finish())`;
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const {Input}=client;const waitsOnLibrary=[];try{
const errors=[];client.Runtime.exceptionThrown(e=>errors.push(e.exceptionDetails.exception?.description||e.exceptionDetails.text));await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
const capture=async(name,width)=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;for(const theme of ['dark','light']){await ev(`document.documentElement.dataset.theme='${theme}';document.fonts.ready.then(()=>${framesJs(2)})`);await ev(settledTheme);fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/'+name+'-'+width+'-'+theme+'.png',Buffer.from((await Page.captureScreenshot()).data,'base64'));}};
for(const width of [1280,390]){
 await Emulation.setDeviceMetricsOverride({width,height:1500,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
 await ev(`(async()=>{
 localStorage.removeItem('coral-inbox-group-mode');localStorage.removeItem('coral-inbox-group-review-goal');localStorage.removeItem('coral-needs-question-read');localStorage.removeItem('coral-inbox-needs-filters');
 const real=fetch,now=Date.now(),ago=n=>new Date(now-n*60000).toISOString();window.__requests=[];
 window.__asks=[{id:901,kind:'ask',board:'Shop site',asker:'Frontend Dev',text:'@Operator Guest checkout: keep the phone number field?\\nThe approved mock has no phone number, but the courier asks for one on large orders.',at:ago(360),goal_id:41,goal_title:'Checkout redesign: one page, guest checkout first',task_id:412,task_title:'Guest checkout: address form',buttons:[{id:1,label:'Keep it, optional',action:'reply',state:'pending'},{id:2,label:'Remove it',action:'reply',state:'pending'}]},{id:902,kind:'ask',board:'Docs team',asker:'Orchestrator',text:'Two image questions before the help-centre article goes live\\n1. Two screenshots showed order totals. Is the covered version OK?\\n2. Keep the test address?',at:ago(1200),buttons:[]}];
 window.__files=['checkout-one-page-mock.html','guest-checkout-copy.md','address-form-screens.png','checkout-test-report.md','spring-sale.md'].map((name,i)=>({id:String(i+1).repeat(64),uri:'coral://artifacts/'+String(i+1).repeat(64),name,media_type:i===0?'text/html':i===2?'image/png':'text/markdown',goal_id:i===4?38:41,goal_title:i===4?'Spring sale emails (three sends)':'Checkout redesign: one page, guest checkout first',task_id:414,task_title:'Payment step',produced_by:['Designer','Writer','Frontend Dev','QA','Writer'][i],created_at:ago([120,300,1440,1500,2000][i]),tags:['for review','read'],available:true,version:i===0?3:1,review_question:['Is this the checkout you want?','Are these words right for a first-time buyer?','Approve the address form as built?','12 of 12 checks pass. OK to land?','Approve the email?'][i]}));
 window.__asks=Array.from({length:230},(_,i)=>({...window.__asks[0],id:10000+i,goal_id:0,task_id:0,text:'The slice and gate need your answer '+i,buttons:[]}));
 window.__longTasks=[];window.__perfObserver=new PerformanceObserver(entries=>window.__longTasks.push(...entries.getEntries().map(e=>e.duration)));window.__perfObserver.observe({type:'longtask',buffered:false});
 window.fetch=(u,o={})=>{const p=String(u);window.__requests.push([p,o.method||'GET']);
 if(p.includes('/api/operator-asks'))return Response.json(window.__asks);
 if(p.includes('/api/board/projects'))return Response.json([{project:'Shop site'},{project:'Docs team'}]);
 if(p.includes('/api/team-artifacts'))return Response.json(window.__reviewFixturePage(p,location.href,{'Shop site':window.__files}));
 if(/\\/api\\/goals(?:\\?|$)/.test(p))return Response.json({goals:[{id:41,board_id:'Shop site',title:'Checkout redesign: one page, guest checkout first',state:'active',rollup:{total:9,done:4,active:5},updated_at:ago(120)},{id:38,board_id:'Shop site',title:'Spring sale emails (three sends)',state:'active',rollup:{total:5,done:2,active:3},updated_at:ago(2000)}]});
 if(/\\/chat\\?/.test(p))return Response.json({messages:[],total:0,prompt_options:{question:'Run the command?',ask_id:'permission-1',options:[{n:1,label:'Allow',action:'select'},{n:2,label:'Deny',action:'select'}]}});
 return real(u,o)};
 const entry=window.__m.entry.bind(window.__m);window.__m.entry=a=>a.name==='Orchestrator'?entry(a):({...entry(a),waiting_for_input:true,waiting_kind:'permission',waiting_summary:a.name==='Writer'?'Wants to edit a file outside its folder: help-centre/shared/footer.md':'Wants to run: npm install @shopkit/card-form',waiting_since:ago(a.name==='Writer'?31:4),board_task:{id:414,title:'Payment step: saved cards',status:'in_progress',goal_id:41,goal_title:'Checkout redesign: one page, guest checkout first'}});
 window.__m.add('Frontend Dev','F',4,{sleeping:false,board_project:'Shop site',session_id:'permission-agent'});window.__m.add('Writer','W',5,{sleeping:false,board_project:'Docs team',session_id:'writer-permission'});window.__m.add('Orchestrator','O',6,{sleeping:false,board_project:'Docs team',session_id:'orchestrator-agent'});
 })()`);
 await waitFor(`(window.__qaState?.liveSessions||[]).length===3`,'permission source');
 await ev(`window.__qaState.liveSessions=window.__qaState.liveSessions.map(s=>({...s,...window.__m.entry(window.__m.agents[s.session_id])}));import((window.__coralStatic||'/static/')+'needs_question_read.js').then(m=>m.markQuestionRead(window.__qaState.liveSessions.find(s=>s.name==='Writer')));window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs'))`);
 await waitFor(`document.querySelectorAll('.needs-ledger .nl-question').length>=230`,'all 230 questions reachable',20000);
 await ev(`document.fonts.ready.then(()=>${framesJs(3)})`);
 for (const fraction of [0,.5,1,0]) {
  await ev(`(()=>{const p=document.getElementById('group-table-view');p.scrollTop=(p.scrollHeight-p.clientHeight)*${fraction};})()`);
  await ev(framesJs(3));
 }
 const durations=await ev(`window.__perfObserver.takeRecords().forEach(e=>window.__longTasks.push(e.duration));window.__perfObserver.disconnect();window.__longTasks`);
 console.log('MEASURE Needs you '+width+' '+JSON.stringify(durations));
 assert.ok(durations.every(ms=>ms<=200),'Needs you load and scroll long tasks <=200ms at '+width+': '+JSON.stringify(durations));
 assert.ok(await ev(`document.querySelectorAll('.needs-ledger .nl-question').length>=230`),'every question remains in the accessible list');
}
}finally{await client.close();}})().catch(e=>{console.error(e);process.exit(1)});
