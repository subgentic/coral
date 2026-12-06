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
 // Trigger the request deadline deterministically while fetch remains unresolved.
 await ev(`window.__realTimeout=setTimeout;window.setTimeout=(fn,ms,...args)=>{if(ms===15000){window.__deadline=fn;return window.__realTimeout(()=>{},60000);}return window.__realTimeout(fn,ms,...args);};window.__hung=window.__check('claude',window.__new,{force:true});true`);
 await waitFor(`window.__answers.length===1`,'hung request started',5000);
 assert.equal(await ev(`typeof window.__deadline`),'function','shared check has a deadline');
 await ev(`window.__deadline();true`);await ev(`window.__hung`);
 assert.equal(await ev(`window.__new.hasAttribute('data-blocks-launch')`),false,'timeout releases the CLI blocker');
 assert.match(await ev(`window.__new.textContent`),/timed out/i,'timeout is unknown, not missing');
 assert.doesNotMatch(await ev(`window.__new.textContent`),/was not found/);
 await ev(`window.setTimeout=window.__realTimeout;window.__retry=window.__check('claude',window.__new);true`);
 await waitFor(`window.__answers.length===2`,'timeout frees shared request for normal retry',5000);
 await ev(`window.__answers.pop()(true);true`);await ev(`window.__retry`);
 await ev(`window.__answers.shift()(false);true`);await ev(`Promise.resolve()`);
 assert.equal(await ev(`window.__new.hasAttribute('data-blocks-launch')`),false,'late timeout response cannot overwrite newer success');
 // A failed check is not evidence that a previously missing CLI is still missing.
 for(const mode of ['403','network','json']) {
  await ev(`window.__missing=window.__check('claude',window.__new,{force:true});true`);
  await waitFor(`window.__answers.length===1`,'seed missing',5000);
  await ev(`window.__answers.shift()(false);true`);await ev(`window.__missing`);
  await ev(`window.__savedFetch=window.fetch;window.fetch=(u,o)=>new URL(String(u),location.href).pathname==='/api/system/cli-check'?${mode==='network'?"Promise.reject(new Error('Network unavailable'))":mode==='403'?"Promise.resolve(new Response('',{status:403}))":"Promise.resolve(new Response('{bad json'))"}:window.__savedFetch(u,o);true`);
  await ev(`window.__check('claude',window.__new,{force:true})`);
  assert.equal(await ev(`window.__new.hasAttribute('data-blocks-launch')`),false,mode+' failure releases existing blocker');
  assert.doesNotMatch(await ev(`window.__new.textContent`),/was not found/,mode+' is unknown');
  await ev(`window.fetch=window.__savedFetch;true`);
 }
 console.log('PASS latest CLI result reaches replaced line; pending and missing block launch');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exit(1);});
