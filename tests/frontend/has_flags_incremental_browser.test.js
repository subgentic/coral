// Task #27652: a change under a big list element re-checks only the names it can turn. A goal row's error line removed under .ir-list ran all of F3's
// descendant searches over the whole 312-row list (10 ms at CPU x4, twice on each Inbox Goals read); the names must still follow every change that can turn them.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {coralReady} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,ev,PRELOAD,install}=await connect();
 try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
 const settle=`new Promise(r=>setTimeout(r,0))`; // sleep-ok: the flag observers run in a microtask; one macrotask later they are done
 await ev(`(async()=>{const host=document.querySelector('main')||document.body,list=document.createElement('div');list.className='ir-list';list.id='hf-list';
 list.innerHTML='<div class="ir-row" data-row-key="a"><div class="ir-main"><span>1</span><span>2</span></div><span class="ir-time"></span><div class="goal-decision-body"><p class="goal-decision-error">Could not load<button class="btn btn-small">Retry</button></p></div></div>'+Array.from({length:60},(_,i)=>'<div class="ir-row" data-row-key="r'+i+'"><div class="ir-main"><span>row</span></div><span class="ir-time"></span></div>').join('');
 host.append(list);await ${settle};return true;})()`);
 const names=sel=>ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});return ((e.getAttribute('data-kids')||'')+' '+(e.getAttribute('data-deep')||'')).trim().split(/\\s+/);})()`);
 assert.ok(!(await names('#hf-list')).includes('d-ir-time-not-empty'),'no time shown yet: the list has no d-ir-time-not-empty');
 assert.ok((await names('#hf-list')).includes('d-ir-actions')===false,'the list has no .ir-actions');
 // the change the Goals list makes on each read: a row's error line goes
 const searches=await ev(`(async()=>{const list=document.getElementById('hf-list'),real=Element.prototype.querySelector;let n=0;Element.prototype.querySelector=function(s){if(this===list)n++;return real.call(this,s);};
 try{list.querySelector('.goal-decision-error').remove();await ${settle};}finally{Element.prototype.querySelector=real;}return n;})()`);
 console.log('LIST_SEARCHES '+searches);
 assert.ok(searches<=8,`removing a row's error line searches the whole list for only the names it can turn, not all of them (${searches} searches on the list; task #27652)`);
 // every change that can turn a name still turns it
 await ev(`(async()=>{document.querySelector('#hf-list [data-row-key=r5] .ir-time').textContent='now';await ${settle};return true;})()`);
 assert.ok((await names('#hf-list')).includes('d-ir-time-not-empty'),'a time shown in one row: the list has d-ir-time-not-empty');
 assert.ok((await names('#hf-list [data-row-key=r5]')).includes('d-ir-time-not-empty'),'and so has its row');
 await ev(`(async()=>{document.querySelector('#hf-list [data-row-key=r5] .ir-time').textContent='';await ${settle};return true;})()`);
 assert.ok(!(await names('#hf-list')).includes('d-ir-time-not-empty'),'the time emptied again: the list loses d-ir-time-not-empty');
 await ev(`(async()=>{const m=document.querySelector('#hf-list [data-row-key=a] .ir-main');m.append(document.createElement('span'));await ${settle};return true;})()`);
 assert.ok((await names('#hf-list [data-row-key=a]')).includes('k-ir-main-nth-child-3'),'a third part in a row\'s main: the row has k-ir-main-nth-child-3');
 await ev(`(async()=>{document.querySelector('#hf-list [data-row-key=a] .ir-main').lastElementChild.remove();await ${settle};return true;})()`);
 assert.ok(!(await names('#hf-list [data-row-key=a]')).includes('k-ir-main-nth-child-3'),'the third part gone: the row loses k-ir-main-nth-child-3');
 await ev(`(async()=>{const d=document.createElement('div');d.className='ir-actions';d.innerHTML='<input>';document.querySelector('#hf-list [data-row-key=r9]').append(d);await ${settle};return true;})()`);
 assert.ok((await names('#hf-list')).includes('d-input')&&(await names('#hf-list')).includes('d-ir-actions'),'an input added deep in the list: the list has d-input and d-ir-actions');
 await ev(`(async()=>{document.querySelector('#hf-list [data-row-key=r20] .ir-main span').remove();await ${settle};return true;})()`);
 assert.ok((await names('#hf-list')).includes('d-input'),'an unrelated part removed elsewhere: the list keeps d-input');
 await ev(`(async()=>{document.querySelector('#hf-list .ir-actions').remove();await ${settle};return true;})()`);
 assert.ok(!(await names('#hf-list')).includes('d-input')&&!(await names('#hf-list')).includes('d-ir-actions'),'the input removed: the list loses d-input and d-ir-actions');
 await ev(`document.getElementById('hf-list').remove(),true`);
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
