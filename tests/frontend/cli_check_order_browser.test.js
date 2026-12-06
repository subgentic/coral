// #24762: a forced check belongs to server/provider, even if the form replaces its line.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
(async()=>{const {client,Page,ev,waitFor,PRELOAD,install}=await connect();try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
 await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'prerequisites.js');window.__check=m.checkAgentCLI;const real=fetch;window.__answers=[];window.fetch=(u,o)=>{if(new URL(String(u),location.href).pathname==='/api/system/cli-check')return new Promise(resolve=>window.__answers.push(found=>resolve(new Response(JSON.stringify({found,status:found?'available':'missing'}),{headers:{'Content-Type':'application/json'}}))));return real(u,o);};const host=document.createElement('div');host.id='ordering-fixture';document.body.append(host);window.__line=()=>{const e=document.createElement('div');host.replaceChildren(e);return e;};window.__old=window.__line();window.__seed=window.__check('claude',window.__old,{force:true});return true;})()`);
 await waitFor(`window.__answers.length===1`,'seed requested',5000);
 await ev(`window.__answers.shift()(true);true`);await ev(`window.__seed`);
 await ev(`window.__pending=window.__check('claude',window.__old,{force:true});true`);
 await waitFor(`window.__answers.length===1`,'forced check held',5000);
 await ev(`window.__new=window.__line();window.__next=window.__check('claude',window.__new);true`);
 // New line must use the latest in-flight check, rather than issuing an independent stale check.
 assert.equal(await ev(`window.__new.dataset.blocksLaunch`),'1','replacement stays blocked while latest check is pending');
 await ev(`window.__answers.shift()(false);true`);
 await waitFor(`window.__new.dataset.blocksLaunch==='1'&&/was not found/.test(window.__new.textContent)`,'missing result reaches replacement',5000);
 assert.equal(await ev(`window.__answers.length`),0,'replacement shares latest provider check');
 await ev(`window.__check('terminal',window.__new);true`);
 assert.equal(await ev(`window.__new.hasAttribute('data-blocks-launch')`),false,'terminal has no CLI prerequisite');
 console.log('PASS latest CLI result reaches replaced line; pending and missing block launch');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exit(1);});
