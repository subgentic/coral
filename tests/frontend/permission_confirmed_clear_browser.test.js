// #26405: a confirmed Deny must clear without a subsequent feed/history update.
'use strict';
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {BASE}=require('./test_base');
(async()=>{
 const {client,Page,Emulation,ev,PRELOAD,install,select}=await connect();
 try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 for(const width of [1280,390]){
 await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
 await Page.navigate({url:BASE});await Page.loadEventFired();await install();
 await ev(`window.__m.add('confirmed-permission','Permission',5,{sleeping:false});true`);await select('confirmed-permission');
 for(const mode of ['success','failure','changed','toggle']){
 const r=await ev(`(async()=>{
 const m=await import((window.__coralStatic||'/static/')+'prompt_answer.js');
 const card=document.createElement('div');card.className='chat-needs-input';card.dataset.key='old';card.innerHTML='<button class="cni-answer">No</button>';document.body.append(card);
 const original=window.fetch;let respond;window.fetch=(u,o)=>String(u).includes('/answer-prompt')?new Promise(r=>respond=r):original(u,o);
 const began=performance.now();const pending=m.sendPromptAnswer(card,4,'No',${JSON.stringify(mode==='toggle'?'toggle':'select')});
 await Promise.resolve();const before=card.isConnected;
 if(${JSON.stringify(mode)}==='changed')card.dataset.key='new';
 respond(new Response(JSON.stringify(${JSON.stringify(mode==='failure'?{error:'Still open',code:'answer_sent_prompt_open'}:mode==='toggle'?{ok:true,prompt_options:null}:{ok:true,answered:'No',at:123})}),{status:${mode==='failure'?409:200},headers:{'Content-Type':'application/json'}}));
 await pending;const result={before,connected:card.isConnected,elapsed:performance.now()-began,disabled:card.querySelector('button').disabled};window.fetch=original;card.remove();return result;
 })()`);
 assert.equal(r.before,true,'never clear before server confirms');
 assert.equal(r.connected,mode!=='success',width+' '+mode+': '+JSON.stringify(r));
 if(mode==='success')assert.ok(r.elapsed<300,JSON.stringify(r));
 }
 }
 console.log('confirmed permission clears immediately; errors, changed cards and toggles remain');
 }finally{await client.close()}
})().catch(e=>{console.error(e);process.exit(1)});
