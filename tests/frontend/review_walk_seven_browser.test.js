// Walk 6/7: review controls use one composer, current thread counts and touch targets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {connect} = require('./agent_view_harness');
const {coralReady,framesJs} = require('./helpers/wait');
const BASE=require('./test_base').BASE, HEX='7'.repeat(64), OLD='6'.repeat(64);
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect(); const failures=[];
 const check=(v,s)=>{if(v!==true)failures.push(s);};
 const shot=async n=>{if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/review-walk-${n}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}};
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setEmulatedMedia({features:[{name:'pointer',value:width===390?'coarse':'fine'}]});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(()=>{const real=fetch;const json=x=>Promise.resolve(new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}}));window.__resolved=[];
    window.__reviewRow={id:'${HEX}',uri:'coral://artifacts/${HEX}',name:'FAQ.md',media_type:'text/markdown',available:true,tags:['for review'],team:'walk-review',board_id:'walk-review',produced_by:'Writer',version:2,created_at:new Date().toISOString()};
    window.__threads=[{id:1,body:'Earlier request',anchor:{whole:true},artifact_id:'${OLD}',from_version:1,carried:'gone',author:{kind:'owner',name:'Operator'},created_at:new Date().toISOString(),can:{reply:true,resolve:true}},{id:2,body:'Check wording',anchor:{whole:true},author:{kind:'owner',name:'Operator'},created_at:new Date().toISOString(),can:{reply:true,resolve:true}}];
    window.fetch=(u,o={})=>{const url=new URL(String(u),location.href);if(url.pathname==='/api/team-artifacts')return json(window.__reviewFixturePage(u,location.href,{'walk-review':[window.__reviewRow,{id:'8'.repeat(64),hex:'8'.repeat(64),name:'ROADMAP.md',file_id:'roadmap',version:1,uri:'coral://artifacts/'+'8'.repeat(64)}]}));
     if(url.pathname.endsWith('/tags')&&o.method==='PUT')return json({});
     if(url.pathname.includes('/review-drafts'))return json({drafts:[],count:0,revision:0,drafts_supported:true,can_write:true,can_send:true,targets:['Editor']});
     if(url.pathname.endsWith('/review')&&o.method==='POST')return json({changed:true,review:{state:'approved'},delivered:true,to:'Writer',batch:{status:'sent',results:[{agent:'Editor',state:'sent'}]}});
     if(url.pathname.includes('/comments')){if(url.pathname.endsWith('/resolve')){__resolved.push(Number(url.pathname.split('/').at(-2)));__threads=__threads.map(c=>__resolved.includes(c.id)?{...c,resolved_at:new Date().toISOString()}:c);return json(__threads.find(c=>c.id===__resolved.at(-1)));}return json({comments:__threads,locked:false,you:{kind:'owner',can_comment:true,can_lock:true},limits:{body:8192}});}
     if(url.pathname==='/api/artifacts/${HEX}')return Promise.resolve(new Response('# FAQ\\n\\nRead the [Roadmap](ROADMAP.md).',{headers:{'content-type':'text/markdown'}}));return real(u,o);};return true;})()`);
   await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'artifact_viewer.js');m.openArtifactViewer('${HEX}',{filename:'FAQ.md',board:'walk-review'});return true;})()`);
   await waitFor(`document.querySelector('#artifact-viewer[data-document-review] .ac-count')`,'review and comments');await ev(framesJs(5));
   await ev(framesJs(8));
   check(await ev(`!!document.querySelector('.artifact-viewer-markdown a[href="coral://artifacts/${'8'.repeat(64)}"]')`),`${width}: sibling Markdown link names the same-team artifact`);
   check((await ev(`document.querySelector('.ac-count').textContent`))==='1 open',`${width}: old missing text does not count as current open`);
   if(width===390){if(process.env.CORAL_MUTATE_FULLSCREEN40){await ev(`document.querySelector('.artifact-viewer-fullscreen').style.cssText+=';transition:none!important;min-width:40px!important;width:40px!important;max-width:40px!important;box-sizing:border-box!important';true`);await ev(framesJs(3));console.log('40px mutant',await ev(`(()=>{const r=document.querySelector('.artifact-viewer-fullscreen').getBoundingClientRect();return {width:r.width,height:r.height};})()`));}check(await ev(`(()=>{const r=document.querySelector('.artifact-viewer-fullscreen').getBoundingClientRect();return r.width>=44&&r.height>=44;})()`),'phone Full screen is 44px');check(!/Tab to|press Enter|Return starts/.test(await ev(`document.querySelector('.ac-panel').innerText`)),'phone hints describe touch');}
   for(const theme of ['light','dark']){await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);await ev(framesJs(3));await shot(`${width}-${theme}-comments`);}
   await ev(`(()=>{const t=document.querySelector('.ac-composer:has(.ac-whole-label) .ac-input');t.value='Keep the draft wording.';t.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.artifact-review-changes').click();return true;})()`);await ev(framesJs(3));
   check(await ev(`(()=>{const a=[...document.querySelectorAll('#artifact-viewer textarea')].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden');return a.length===1;})()`),`${width}: Request changes has one compose box`);
   check(await ev(`document.querySelector('.artifact-review-form label').textContent==='What should change? Send to Editor.'`),`${width}: label names routed Editor, not uploader Writer`);
   check(await ev(`document.querySelector('#artifact-review-text').value==='Keep the draft wording.'`),`${width}: whole-document draft is carried into Request changes`);
   await shot(`${width}-request`);
   await ev(`document.querySelector('#artifact-review-text').value='Edited draft wording.';document.querySelector('.artifact-review-cancel').click();true`);
   check(await ev(`document.querySelector('.ac-composer:has(.ac-whole-label) .ac-input').value==='Edited draft wording.'`),`${width}: Cancel restores edited words to the whole-document draft`);
   await ev(`(()=>{const t=document.querySelector('.ac-composer:has(.ac-whole-label) .ac-input');t.value='';t.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.artifact-review-approve').click();return true;})()`);await ev(framesJs(5));
   check(await ev(`!![...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/Approve and resolve/.test(b.textContent))`),`${width}: Approve offers one action to resolve open threads`);
   check(await ev(`document.getElementById('confirm-modal-message').textContent.startsWith('This version has 1 open thread.')`),`${width}: approval leads with the current open count`);
   await shot(`${width}-approve-checked`);
   await ev(`document.querySelector('#confirm-modal-choice input').click();true`);
   check(await ev(`document.getElementById('confirm-modal-yes').textContent==='Approve'&&!document.querySelector('#confirm-modal-choice input').checked`),`${width}: unchecked approval does not resolve threads`);
   await shot(`${width}-approve-unchecked`);
   await ev(`document.querySelector('#confirm-modal-choice input').click();true`);
   const resolve=await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/Approve and resolve/.test(b.textContent));if(b)b.click();return !!b;})()`);
   if(resolve){await waitFor(`__resolved.includes(2)`,'approval resolves selected open threads');check(await ev(`[...document.querySelectorAll('.toast-message')].some(t=>t.textContent.includes('Editor was told'))`),'approval names response recipient');}
   await ev(`document.querySelector('.artifact-viewer-close').click();true`);
   await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'operator_asks.js');m.openAskDialog({board:'walk-review',asker:'Editor',kind:'agent',id:91,at:new Date().toISOString(),text:'Which license?',options:['MIT','Apache-2.0','GPL-3.0']});return true;})()`);
   await waitFor(`document.querySelectorAll('.inbox-ask-offer button').length===3`,'structured question options');
   check(await ev(`[...document.querySelectorAll('.inbox-ask-offer button')].map(b=>b.textContent).join(',')==='MIT,Apache-2.0,GPL-3.0'`),`${width}: structured options remain quick picks`);
   if(width===390)check(await ev(`[...document.querySelectorAll('.inbox-ask-offer button')].every(b=>{const r=b.getBoundingClientRect();return r.width>=44&&r.height>=44;})`),'phone structured answer choices are finger sized');
   if(width===390)check(await ev(`!/Enter|Tab|Return/.test(document.querySelector('.inbox-ask-dialog').innerText)`),'phone reply hints describe touch');
   await shot(`${width}-question`);
   await ev(`document.querySelector('dialog.inbox-ask-dialog').close();true`);
   await ev(`(async()=>{const json=x=>Promise.resolve(new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}})),real=fetch;window.__answerCount=0;window.__askNow='first';window.fetch=(u,o={})=>{const path=new URL(String(u),location.href).pathname;if(path.endsWith('/chat'))return json({messages:[],prompt_options:{ask_id:__askNow,question:'Pick a color',options:[{n:1,label:'Red',action:'select'}]}});if(path.endsWith('/answer-prompt')){__answerCount++;return __answerCount===1?json({ok:true}):Promise.resolve(new Response(JSON.stringify({code:'ask_changed'}),{status:409,headers:{'content-type':'application/json'}}));}return real(u,o);};const m=await import((window.__coralStatic||'/static/')+'inbox_answer.js');const s={name:'walk-agent',agent_type:'claude',session_id:'walk-agent',waiting_for_input:true,waiting_kind:'question'};const host=document.createElement('div');host.id='answer-race';host.append(m.answerCell(s,{dismiss:false}),m.answerCell(s,{dismiss:false}));document.body.append(host);return true;})()`);
   await waitFor(`document.querySelectorAll('#answer-race .inbox-answer').length===2`,'two views of one question');
   await ev(`document.querySelectorAll('#answer-race .inbox-answer').forEach(b=>b.click());true`);
   await waitFor(`document.querySelector('#answer-race .inbox-answered')`,'answer succeeds',5000,`({body:document.querySelector('#answer-race')?.innerText,toasts:[...document.querySelectorAll('.toast-message')].map(t=>t.textContent),count:__answerCount})`);await ev(framesJs(8));
   check(await ev(`__answerCount===1&&!Array.from(document.querySelectorAll('.toast-message')).some(t=>t.textContent.includes('That question changed'))`),`${width}: duplicate views send one answer and no stale warning after success`);
   await ev(`document.getElementById('answer-race').remove();true`);
   await ev(`(()=>{const real=fetch;window.fetch=(u,o={})=>new URL(String(u),location.href).pathname==='/api/operator-asks'?Promise.resolve(new Response(JSON.stringify([{board:'walk-review',kind:'ask',id:92,asker:'Editor',text:'Which berth size should we use?',at:new Date().toISOString()}]),{headers:{'content-type':'application/json'}})):real(u,o);window.switchNavTab('hub-inbox');return true;})()`);
   await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
   await waitFor(`document.querySelector('#group-table-view .nl-question .nl-answer-only button')`,'plain question at rest');
   check(await ev(`(()=>{const b=document.querySelector('#group-table-view .nl-question .nl-answer-only button');return b.textContent==='Answer'&&getComputedStyle(b).visibility==='visible'&&b.getBoundingClientRect().height>0;})()`),`${width}: plain question offers Answer at rest`);
   if(width===1280)check(await ev(`(()=>{const row=document.querySelector('#group-table-view .nl-question'),b=row.querySelector('.nl-answer-only button').getBoundingClientRect(),agent=row.querySelector('.ir-context').getBoundingClientRect();return b.top-agent.bottom<=10&&row.getBoundingClientRect().height<=100;})()`),'desktop Answer directly follows the agent without a blank line');
   await shot(`${width}-answer-rest`);



  }
  check(await ev(`(async()=>{const real=fetch;window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;if(p.endsWith('/tasks'))return Promise.resolve(new Response(JSON.stringify({tasks:[{id:919,status:'completed',updated_at:'2026-12-01T00:01:00Z'}]}),{headers:{'content-type':'application/json'}}));return real(u,o);};const tasks=await import((window.__coralStatic||'/static/')+'inbox_row_tasks.js');if(!tasks.rememberTaskFacts)return false;tasks.rememberTaskFacts('local',[{id:919,status:'in_progress',updated_at:'2026-12-01T00:00:00Z'}]);const goal=await import((window.__coralStatic||'/static/')+'goal_view.js');await goal.readGoalJSON('walk-review','/tasks?goal_id=9');return tasks.taskFacts('local',[919],()=>{}).get(919)?.status==='completed';})()`),'Needs you shares the fresh status read by the goal page');
  assert.deepEqual(failures,[],failures.join('\n'));
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
