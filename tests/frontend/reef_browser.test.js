// Reef fixtures use the Backend Dev's #22935 contract. No real agent is woken or mutated.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const stub=`(()=>{const real=fetch,now=Date.now(),members=[{name:'Orchestrator',role:'Orchestrator',state:'working',context_pct:12},{name:'Builder',role:'Builder',state:'idle',context_pct:20,state_at_from:{state:'unknown'}}];window.__reefPoll=0;window.fetch=(u,o)=>{const p=new URL(String(u),location.href);const json=x=>Promise.resolve(new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}}));if(p.pathname==='/api/board/projects'&&location.pathname.includes('/reef/'))return json(['reef-test']);if(p.pathname==='/api/board/reef-test/reef/now')return json({board:'reef-test',now:new Date(now).toISOString(),members});if(p.pathname==='/api/board/reef-test/reef'){window.__reefPoll++;const from=Date.parse(p.searchParams.get('from')),live=Date.now()-from<10000;return json({board:'reef-test',from:new Date(from).toISOString(),to:p.searchParams.get('to'),now:new Date().toISOString(),members,truncated:false,events:live?[{id:'wait',t:new Date().toISOString(),kind:'agent.waiting',agent:'Builder'},{id:'new',t:new Date().toISOString(),kind:'agent.launched',agent:'New worker'}]:[{id:'start',t:new Date(from+60000).toISOString(),kind:'agent.working',agent:'Builder'},{id:'sleep',t:new Date(from+120000).toISOString(),kind:'agent.slept',agent:'Builder'},{id:'post',t:new Date(from+180000).toISOString(),kind:'post',agent:'Builder',body:'SECRET MESSAGE MUST NEVER APPEAR'}]});}return real(u,o);};})();`;
 const D="(document.querySelector('#reef-view iframe')?.contentDocument)";
 const W="(document.querySelector('#reef-view iframe')?.contentWindow)";
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Page.addScriptToEvaluateOnNewDocument({source:stub});
  for(const [width,theme] of [[1280,'dark'],[1280,'light'],[390,'dark'],[390,'light']]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/#/reef'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','settings');
   await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)};true`);
   await waitFor(`!!${D}?.querySelector('[data-agent-name="Builder"]')`,`${width}: Reef snapshot loaded`,8000);
   const before=await ev(`${D}.querySelector('[data-agent-name="Builder"]').getAttribute('transform')`);
   await waitFor(`${D}.querySelector('#log').textContent.includes('Builder is waiting for you')`,`${width}: live event arrives`,7000);
   await waitFor(`${D}.querySelector('[data-agent-name="Builder"]').getAttribute('transform')!==${JSON.stringify(before)}`,`${width}: live event moves creature`,3000);
   assert.equal(await ev(`!!${D}.querySelector('[data-agent-name="New worker"]')`),true,'new live agent joins the scene');
   assert.equal(await ev(`${D}.querySelector('#log .bad')?.textContent.includes('Builder is waiting for you')`),true,'waiting sentence uses trouble color');
   assert.equal(await ev(`${D}.getElementById('log').textContent.includes('agent.waiting')`),false,'feed names stay out of event copy');
   await ev(`${D}.getElementById('mReplay').click();true`);
   await waitFor(`${D}.getElementById('reef-status').textContent.startsWith('Names')`,`${width}: Replay ready`,5000);
   await ev(`${D}.querySelector('#chips button[data-id="a1"]').click();true`);
   assert.ok((await ev(`${D}.getElementById('info').textContent`)).includes('unknown'),'historical gap stays unknown');
   await ev(`(()=>{const d=${D},s=d.getElementById('seek');s.value=3;s.dispatchEvent(new Event('input',{bubbles:true}));d.querySelector('#chips button[data-id="a1"]').click();return true;})()`);
   assert.ok((await ev(`${D}.getElementById('info').textContent`)).includes('asleep'),`${width}: seek applies recorded state`);
   assert.equal(await ev(`${D}.body.textContent.includes('SECRET MESSAGE')`),false,'no message text');
   await ev(`${D}.getElementById('kopts').open=true;${D}.querySelectorAll('#kSkin button')[3].click();true`);
   assert.equal(await ev(`${D}.querySelectorAll('#kSkin button')[3].getAttribute('aria-pressed')`),'true');
   assert.equal(await ev(`${D}.documentElement.dataset.theme`),theme,'embedded page follows app theme');
   const dir=process.env.CORAL_SCREENSHOT_DIR;if(dir){require('node:fs').mkdirSync(dir,{recursive:true});require('node:fs').writeFileSync(require('node:path').join(dir,'reef-'+width+'-'+theme+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
   await ev(`${W}.location.reload();true`);
   await waitFor(`${D}?.querySelectorAll('#kSkin button')[3]?.getAttribute('aria-pressed')==='true'`,`${width}: keeper persists after reload`,5000);
  }
  await Emulation.setEmulatedMedia({features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await ev(`${W}.location.reload();true`);await waitFor(`!!${D}?.querySelector('[data-agent-name="Builder"]')`,'reduced motion snapshot',5000);
  assert.equal(await ev(`${D}.getElementById('play').disabled`),true,'reduced motion does not animate playback');
  await ev(`import((window.__coralStatic||'/static/')+'jump_to.js').then(m=>m.openJumpTo('commands'));true`);
  await waitFor(`!!document.getElementById('jump-input')`,'palette ready',5000);
  await ev(`(()=>{const i=document.getElementById('jump-input');i.value='reef';i.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
  await waitFor(`[...document.querySelectorAll('#jump-list li')].some(e=>e.textContent==='Reef')`,'Reef palette result',5000);
  console.log('PASS Reef: Live movement, Replay seek, no message text, keeper persistence, reduced motion, palette at 1280 and 390');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
