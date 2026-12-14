// #26353: shared immediate Inbox feedback, pending redraw, refusal rollback and reduced motion.
const assert = require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();try{
await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
for(const width of [1280,390])for(const reduced of [false,true]){
 await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
 await Emulation.setEmulatedMedia({features:[{name:'prefers-reduced-motion',value:reduced?'reduce':'no-preference'}]});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
 await ev(`import((window.__coralStatic||'/static/')+'lazy_styles.js').then(m=>m.loadStyles('needs_actions.css')).then(()=>import((window.__coralStatic||'/static/')+'inbox_action_feedback.js')).then(m=>{window.__feedback=m;return true})`);
 for(const verb of ['Approving','Denying','Requesting changes','Dismissing','Answering','Saving for later','Marking done','Closing goal']){
 const got=await ev(`(()=>{const old=document.getElementById('feedback-fixture');old?.remove();const host=document.createElement('div');host.id='feedback-fixture';host.innerHTML='<div class="nl-row" data-needs-key="fixture"><button>Act</button><button disabled>Unavailable</button><span>Release plan</span></div>';document.body.append(host);const row=host.firstChild,b=row.querySelector('button'),t=performance.now();b.onclick=()=>{window.__pending=window.__feedback.beginInboxAction(row,${JSON.stringify(verb+': Release plan…')})};b.click();return {ms:performance.now()-t,busy:row.getAttribute('aria-busy'),said:row.querySelector('[role=status]')?.textContent,disabled:b.disabled}})()`);
 assert.ok(got.ms<100,JSON.stringify(got));assert.equal(got.busy,'true');assert.equal(got.disabled,true);assert.ok(got.said.startsWith(verb));
 await waitFor(`document.querySelector('#feedback-fixture .inbox-action-leaving')!==null`,'pending row collapses',3000);
 const replacement=await ev(`(()=>{const host=document.getElementById('feedback-fixture');host.innerHTML='<div class="nl-row" data-needs-key="fixture"><button>Act</button><button disabled>Unavailable</button><span>Release plan</span></div>';window.__feedback.restoreInboxAction(host.firstChild);return {busy:host.firstChild.getAttribute('aria-busy'),leaving:host.firstChild.classList.contains('inbox-action-leaving'),motion:getComputedStyle(host.firstChild).transitionDuration}})()`);
 assert.equal(replacement.busy,'true');assert.equal(replacement.leaving,true);if(reduced)assert.equal(replacement.motion,'0s');
 const refusal=await ev(`(()=>{window.__pending.fail(new Error('Server refused the action'));const row=document.querySelector('#feedback-fixture .nl-row');return {busy:row.hasAttribute('aria-busy'),leaving:row.classList.contains('inbox-action-leaving'),buttons:[...row.querySelectorAll('button')].map(b=>b.disabled),error:row.querySelector('[role=alert]')?.textContent}})()`);
 assert.equal(refusal.busy,false);assert.equal(refusal.leaving,false);assert.deepEqual(refusal.buttons,[false,true]);assert.equal(refusal.error,'Server refused the action');
 assert.equal(await ev(`(()=>{const row=document.querySelector('#feedback-fixture .nl-row');window.__pending=window.__feedback.beginInboxAction(row,'Saved');return row.getAttribute('aria-busy')==='true' && row.querySelector('[role=status]')?.textContent==='Saved' && !row.querySelector('[role=alert]')})()`),true,'retry replaces the previous error with pending feedback');
 await ev(`window.__pending.done();true`);
 assert.equal(await ev(`!!document.querySelector('#feedback-fixture [aria-busy=true]')`),false);
 }
 console.log(`PASS ${width} reduced=${reduced}: all action labels, immediate feedback, redraw and refusal`);
}
}finally{await client.close()}})().catch(e=>{console.error(e);process.exit(1)});
