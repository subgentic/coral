// #22675 (the Operator: "Still seeing 1 unread and 1+, but no unread items in my needs you inbox"): the Inbox tab's badge, the phone bar's badge, the sidebar's Needs you count, the list's
// "N new" and the rows that carry the New tag are one number. Seeded at 1280 and 390: questions to the Operator (two unread, one already opened), a waiting agent's question already opened,
// a permission prompt, files for review (one unread, two read), a file sent back to its agent (the Waiting on an agent tab) and a muted unread file (filtered out of Needs you).
// An opened question stays in the list without New, so it is not counted either (#22094 kept it in the badge: "1" over "0 new"). Then one question is marked read from the list: every number drops by one.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness'),{coralReady}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
const {safePaused}=require('./helpers/paused');
const { alone } = require('./helpers/bundle_files'); // modules merged into one file (task #27434)
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();try{
const errors=[];client.Runtime.exceptionThrown(e=>errors.push(e.exceptionDetails.exception?.description||e.exceptionDetails.text));await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
const S=`(window.__coralStatic||'/static/')`;
// Every number on screen that says how many Needs you items are unread, and the New tags of the rows.
const numbers=width=>ev(`(()=>{const t=n=>n&&!n.hidden?n.textContent.trim():'';const sum=document.querySelector(${width===390?`'.nl-phone-count'`:`'.nl-summary-new'`})?.textContent||'';
 return {tab:t(document.getElementById('nav-tab-hub-inbox-badge')),phone:t(document.getElementById('phone-nav-inbox-badge')),sidebar:t(document.querySelector('.view-list-item[data-key="needs"] .view-list-count')),
 listNew:(/(\\d+) unread/.exec(sum)||[])[1]||'',tagged:String(document.querySelectorAll('.needs-ledger .nl-row .nl-new').length)};})()`);
const agree=(n,want,width,when)=>{const keys=width===390?['phone','listNew','tagged']:['tab','sidebar','listNew','tagged'];for(const k of keys)assert.equal(n[k],String(want),`${width} px ${when}: ${k} says ${JSON.stringify(n[k])}, the list has ${want} New rows: ${JSON.stringify(n)}`);};
const seed=async()=>{
 await ev(`(()=>{['coral-inbox-group-mode','coral-needs-question-read','coral-inbox-needs-filters','coral-inbox-needs-tab'].forEach(k=>localStorage.removeItem(k));
 const real=fetch,now=Date.now(),ago=n=>new Date(now-n*60000).toISOString();
 window.__asks=[{id:901,kind:'ask',board:'Shop site',asker:'Frontend Dev',text:'@Operator Keep the phone number field?',at:ago(30),buttons:[]},{id:902,kind:'ask',board:'Shop site',asker:'Orchestrator',text:'@Operator Ship the sale email today?',at:ago(60),buttons:[]},{id:903,kind:'ask',board:'Shop site',asker:'QA',text:'@Operator Is the old checkout still needed?',at:ago(90),buttons:[]}];
 const file=(n,name,tags,extra={})=>({id:String(n).repeat(64),uri:'coral://artifacts/'+String(n).repeat(64),name,media_type:'text/markdown',produced_by:'Writer',created_at:ago(100+n),tags,available:true,version:1,review_question:'OK?',...extra});
 window.__files=[file(1,'unread-report.md',['for review']),file(2,'read-report.md',['for review','read']),file(3,'read-notes.md',['for review','read']),file(4,'sent-back.md',['for review','changes requested']),file(5,'muted-draft.md',['for review'],{muted:true})];
 window.fetch=(u,o={})=>{const p=String(u);
  if(p.includes('/api/operator-asks'))return Promise.resolve(Response.json(window.__asks));
  if(p.includes('/api/board/projects'))return Promise.resolve(Response.json([{project:'Shop site'}]));
  if(p.includes('/api/team-artifacts'))return Promise.resolve(Response.json(window.__reviewFixturePage(p,location.href,{'Shop site':window.__files})));
  if(/\\/api\\/goals(?:\\?|$)/.test(p))return Promise.resolve(Response.json({goals:[]}));
  if(/\\/chat\\?/.test(p))return Promise.resolve(Response.json({messages:[],total:0}));
  return real(u,o)};
 const entry=window.__m.entry.bind(window.__m);
 window.__m.entry=a=>a.name==='Builder'?({...entry(a),waiting_for_input:true,waiting_kind:'permission',waiting_summary:'Wants to run: npm test',waiting_since:ago(5)}):a.name==='Asker'?({...entry(a),waiting_for_input:true,waiting_kind:'question',waiting_summary:'Wants to know: which colour?',waiting_since:ago(8)}):entry(a);
 window.__m.add('Builder','B',4,{sleeping:false,board_project:'Shop site',session_id:'builder-permission'});window.__m.add('Asker','A',5,{sleeping:false,board_project:'Shop site',session_id:'asker-question'});
 })()`);
};
// #22725 (the Orchestrator, after Security's note): the badge is drawn only once the unread rule (needs_unread.js, loaded lazily) is in. Before that it shows no number at all, never one above the unread
// rows (counting every row would put the read question back in the badge: the Operator's report). The rule's file is held at the network until the seeded rows are in, then let through.
{ const held=[];let hold=true;await Page.addScriptToEvaluateOnNewDocument({source:alone('needs_unread.js')});await client.Fetch.enable({patterns:[{urlPattern:'*needs_unread.js*',requestStage:'Request'}]});
 safePaused(client,e=>hold?held.push(e.requestId):client.Fetch.continueRequest({requestId:e.requestId}));
 await Emulation.setDeviceMetricsOverride({width:1280,height:1400,deviceScaleFactor:1,mobile:false});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
 await seed();
 await waitFor(`(window.__qaState?.liveSessions||[]).length===2`,'held: the two waiting agents are listed');
 await ev(`window.__qaState.liveSessions=window.__qaState.liveSessions.map(s=>({...s,...window.__m.entry(window.__m.agents[s.session_id])}));true`);
 await ev(`(async()=>{const R=await import(${S}+'needs_question_read.js'),A=await import(${S}+'operator_asks.js');await A.refreshOperatorAsks(true);const a=A.operatorAsks().find(a=>a.id===903);R.markQuestionRead({operatorAsk:a,server:a.server});R.markQuestionRead(window.__qaState.liveSessions.find(s=>s.name==='Asker'));(await import(${S}+'inbox_tab.js')).updateInboxTab();return true})()`);
 assert.ok(held.length>=1,`the unread rule's file was requested and is held (${held.length})`);
 const early=await numbers(1280);
 assert.equal(early.tab,'',`before the unread rule loads the badge shows no number (never one above the 4 unread rows, which counting every row gives: 6): ${JSON.stringify(early)}`);
 hold=false;for(const id of held.splice(0))await client.Fetch.continueRequest({requestId:id});
 await ev(`import(${S}+'review_counts.js').then(m=>m.refreshCounts(true))`);
 await waitFor(`(async()=>{const m=await import(${S}+'ask_filter.js'),c=m.reviewAttentionCount();return c.complete&&c.value===1})()`,'released: the computer counted its one waiting file',15000);
 await ev(`import(${S}+'inbox_tab.js').then(m=>m.updateInboxTab())`); // the redraw the page's own count refresh does: the call above reads the counts without it
 await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent.trim()==='4'`,'once the rule is in, the badge is the 4 unread rows',10000).catch(()=>{});
 assert.equal((await numbers(1280)).tab,'4','once the rule is in, the badge is the 4 unread rows');
 await client.Fetch.disable();
}
for(const width of [1280,390]){
 await Emulation.setDeviceMetricsOverride({width,height:1400,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
 await seed();
 await waitFor(`(window.__qaState?.liveSessions||[]).length===2`,'the two waiting agents are listed');
 await ev(`window.__qaState.liveSessions=window.__qaState.liveSessions.map(s=>({...s,...window.__m.entry(window.__m.agents[s.session_id])}));true`);
 // Opened before (another visit): the agent's question and question 903. Read with the same marks the list writes when a question is opened.
 await ev(`(async()=>{const R=await import(${S}+'needs_question_read.js'),A=await import(${S}+'operator_asks.js');await A.refreshOperatorAsks(true);
  R.markQuestionRead(window.__qaState.liveSessions.find(s=>s.name==='Asker'));const a=A.operatorAsks().find(a=>a.id===903);R.markQuestionRead({operatorAsk:a,server:a.server});
  (await import(${S}+'inbox_tab.js')).updateInboxTab();})()`);
 // Not on the Inbox yet: the badge alone, once the computer's file count is in (an exact count: no '+').
 // The startup count read the real (empty) server and is kept 30 s: count the seeded files again, as a changed file does.
 await ev(`import(${S}+'review_counts.js').then(m=>m.refreshCounts(true))`);
 await waitFor(`(async()=>{const m=await import(${S}+'ask_filter.js'),c=m.reviewAttentionCount();return c.complete&&c.value===1})()`,'the computer counted its one waiting file (exactly)',15000);
 await ev(`import(${S}+'inbox_tab.js').then(m=>m.updateInboxTab())`);
 const before=await numbers(width);
 await ev(`window.switchNavTab('hub-inbox');import(${S}+'inbox_tab.js').then(m=>m.selectInboxTab('needs'))`);
 try{await waitFor(`document.querySelectorAll('.needs-ledger .nl-row').length>=6&&/\\d+ unread/.test(document.querySelector('${width===390?'.nl-phone-count':'.nl-summary-new'}')?.textContent||'')`,'the Needs you list is drawn',15000);}
 catch(e){console.log(JSON.stringify({errors,dom:await ev(`document.querySelector('#group-table-view')?.textContent.slice(0,3000)`)}));throw e;}
 const listed=await numbers(width);
 assert.equal(listed.tagged,'4',`${width} px: the list marks New the two unread questions, the permission and the unread file: ${JSON.stringify(listed)}`);
 assert.equal(width===390?before.phone:before.tab,'4',`${width} px: before the Inbox is opened the badge already counts only the 4 unread items: ${JSON.stringify(before)}`);
 agree(listed,4,width,'on the list');
 // One question marked read from the list: every number drops by one.
 if(width===390){await ev(`document.querySelector('.nl-phone-select')?.click();true`);}
 await ev(`[...document.querySelectorAll('.nl-question')].find(r=>/phone number/.test(r.textContent)).querySelector('.nl-check').click();true`);
 await ev(`[...document.querySelectorAll('.nl-summary button')].find(b=>b.textContent==='Mark as read').click();true`);
 await waitFor(`!document.querySelector('.nl-question:has(.nl-new)')||[...document.querySelectorAll('.nl-question')].filter(r=>r.querySelector('.nl-new')).length===1`,'the question loses its New tag');
 if(width===390)await ev(`document.querySelector('.nl-phone-select')&&[...document.querySelectorAll('.nl-summary button, .nl-phone-summary button')].find(b=>/Cancel|Done/.test(b.textContent))?.click();true`);
 await waitFor(`document.getElementById('${width===390?'phone-nav-inbox-badge':'nav-tab-hub-inbox-badge'}').textContent.trim()==='3'`,'the badge follows the read mark',5000).catch(()=>{});
 agree(await numbers(width),3,width,'after one question is marked read');
 assert.deepEqual(errors,[],'no page errors');
}
console.log('needs_unread_badge: all checks passed');process.exit(0);
}catch(e){console.error(e);process.exit(1);}})();
