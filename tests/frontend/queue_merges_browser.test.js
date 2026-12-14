const { openMergeGroups } = require('./helpers/merges_groups');
// #24501: owner read-only merge state, generic definition words, groups and experimental navigation.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const shotFactory = require('./helpers/scene_shots');
// the Team filter is the shared team picker over a hidden select (task #26578): set it as the picker does
const pickTeam = (ev, key) => ev(`(() => { const s = document.querySelector('.queue-merges #merges-team'); if (!s) return false; s.value = ${JSON.stringify(key)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=shotFactory(Page,'queue-merges');
 // Capture only timers created in the opening click's turn. Spend starts its own
 // 30 s timer lazily, so a page-wide count taken earlier is not a Merges baseline.
 const openMerges=async()=>{
  const created=await ev(`(()=>{const before=new Set(window.__clock30.keys());document.querySelector('#queue-nav-list button[data-key^="deploy:"]').click();const added=[...window.__clock30.keys()].filter(id=>!before.has(id));window.__mergeClock=added[0];return added.length;})()`);
  assert.equal(created,1,'opening Merges starts just one timer immediately');
  await openMergeGroups(ev, waitFor);
 };
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  if(process.env.MERGES_REAL_ENDPOINT==='1'){ const real=await ev(`fetch('/api/merges').then(async r=>({status:r.status,data:await r.json()}))`);assert.equal(real.status,200,'Operator can read integrated endpoint');assert.equal(real.data.queue,null,'isolated install creates no queue');assert.deepEqual(real.data.queues,[]);assert.deepEqual(real.data.rows,[]); }
  await ev(`(()=>{const old=window.fetch.bind(window);window.__mergeWrites=[];window.__mergeReads=[];window.__mergeDecoded=0;window.__mergeMode='ok';window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;const json=(x,status=200)=>{const r=new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json'}});if(p==='/api/merges'){const text=r.text.bind(r);r.text=()=>text().then(body=>{window.__mergeDecoded++;return body;});}return Promise.resolve(r);};if(p==='/api/board/projects')return json([{project:'sample-team'}]);if(p==='/api/merges'){window.__mergeReads.push(String(u));if(o.method&&o.method!=='GET')window.__mergeWrites.push(o.method);if(window.__mergeMode==='error')return json({error:'Not allowed'},403);const row=(id,title,state,release,version)=>({task_id:id,title,board:id===4?'other-team':'sample-team',author:'Builder',requested_by:{name:id%2?'Operator':'Builder',operator:id%2===1},goal:{id:7,title:'Ship safely'},reviewers:[{name:'Reviewer',verdict:'approved',at:'2026-12-05T12:00:00Z'}],approved_at:'2026-12-05T12:00:00Z',approved_head:String(id).repeat(40).slice(0,40),landed:{state,error:state==='unknown'?'Repository read timed out':''},release:{state:release,version}});if(window.__mergeMode==='noqueue')return json({queue:null,queues:[],rows:[],releases:[],next_version:'',capped:false});return json({queue:{id:new URL(String(u),location.href).searchParams.get('queue')?Number(new URL(String(u),location.href).searchParams.get('queue')):1,name:window.__customWords?'Delivery':'Merges',repository:{name:'example',branch:'main',available:true,reason:''},definition:window.__customWords?{description:'Approved work',columns:{task:'Work',change:'Commit',stage:'State'},stages:{waiting:'Queued',landed:'Integrated',released:'Shipped',unknown:'Unread'}}:undefined},queues:window.__mergeMode==='multiple'?[{id:1,name:'Merges'},{id:2,name:'Another queue'}]:[{id:1,name:'Merges'}],next_version:'v1.1.1',releases:[{state:'next',version:'v1.1.1',count:1},{state:'released',version:'v1.1.0',count:1},{state:'none',version:'',count:2}],rows:window.__mergeMode==='empty'?[]:[row(1,'Not landed yet','no','none',''),row(2,'Landed awaiting release','yes','next','v1.1.1'),row(3,'Released change','yes','released','v1.1.0'),row(4,'Read is unknown','unknown','unknown',''),...(window.__mergeExtra||[]).map(i=>row(i,'Added later '+i,'no','none',''))],definition:window.__customWords?{name:'Delivery',description:'Approved work',columns:{task:'Work',change:'Commit',stage:'State'},stages:{waiting:'Queued',landed:'Integrated',released:'Shipped',unknown:'Unread'}}:undefined,capped:false,hidden:window.__mergeHidden||0,hidden_before:window.__mergeHidden?'v2.1.29':''});}return old(u,o);};return true;})()`);
  await ev(`(()=>{const si=window.setInterval.bind(window),ci=window.clearInterval.bind(window);window.__clock30=new Map();window.setInterval=(f,ms,...a)=>{const id=si(f,ms,...a);if(ms===30000)window.__clock30.set(id,f);return id;};window.clearInterval=id=>{window.__clock30.delete(id);return ci(id);};return true;})()`);
  await ev(`window.switchNavTab('queue');true`);
  await waitFor(`!!document.querySelector('#queue-nav-list button[data-key^="deploy:"]')`,'the Deploys section (task #24835)');
  await openMerges();
  await waitFor(`/Not landed yet/.test(document.querySelector('#queue-tab-body').textContent)`,'approved changes');
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await ev(`import((window.__coralStatic||'/static/')+'queue_tab.js').then(m=>m.drawQueueTab());true`);
   if(!process.env.MERGES_BASELINE){
    assert.ok(await ev(`document.querySelector('.queue-merges .queue-merge-goal')?.getAttribute('aria-label').includes('Ship safely')`),'goal context names the linked goal');
    assert.match(await ev(`document.querySelector('.queue-merges .dt-group-toggle').textContent`),/1 Landed/,'release group shows its stage count');
    assert.ok(await ev(`!!document.querySelector('.queue-merges time[datetime="2026-12-05T12:00:00Z"]')`),'approval age carries the machine-readable timestamp');
   }
   if(width===1280) assert.ok(await ev(`document.querySelector('.queue-merges td[data-key="stage"]').getBoundingClientRect().width>=180`),'stage keeps its readable width');
   if(width===390) assert.ok(await ev(`document.querySelector('.queue-merges .dt-mail-open').getBoundingClientRect().width>=280 && document.querySelector('.queue-merges .dt-mail-open').getBoundingClientRect().height<160`),'phone title keeps its row width');
   for(const theme of ['light','dark']){await setTheme(ev,theme);await shot(width+'-'+theme);assert.equal(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),true,'no page overflow');}
   assert.match(await ev(`document.querySelector('#queue-tab-body').textContent`),/Experimental/);
  }
  await ev(`[...document.querySelectorAll('.queue-merges button')].find(b=>b.textContent==='Your requests').click();true`);
  assert.equal(await ev(`document.querySelectorAll('.queue-merges .dt-mail-open').length`),2,'Your requests uses the Operator requester, not the author');
  assert.equal(await ev(`(()=>{const s=document.querySelector('.queue-merges #merges-team');return !!s&&s.nextElementSibling.classList.contains('team-picker-trigger')})()`),true,'the Team filter is the shared team picker (task #26578)');
  assert.ok(await pickTeam(ev,'other-team'),'the team picker is there');
  assert.equal(await ev(`document.querySelectorAll('.queue-merges .dt-mail-open').length`),0,'Team and Your requests intersect');
  assert.match(await ev(`document.querySelector('.queue-merges').textContent`),/No change matches these filters/,'empty result describes the active filters');
  await ev(`[...document.querySelectorAll('.queue-merges button')].find(b=>b.textContent==='Your requests').click();true`);
  assert.equal(await ev(`document.querySelectorAll('.queue-merges .dt-mail-open').length`),1,'Team filter works independently');
  await pickTeam(ev,'');
  assert.equal(await ev(`document.querySelectorAll('.queue-merges .dt-mail-open').length`),4,'All teams restores the rows');
  await ev(`document.querySelector('.queue-merges .dt-group-toggle').click();true`);
  assert.equal(await ev(`document.querySelector('.queue-merges .dt-group-toggle').getAttribute('aria-expanded')`),'false');
  await ev(`document.querySelector('.queue-merges .dt-group-toggle').click();document.querySelector('.queue-merges .dt-mail-open').click();true`);
  await waitFor(`!!document.querySelector('.queue-merges .dt-detail:not([hidden]) .queue-merge-detail')`,'change details');
  assert.match(await ev(`document.querySelector('.queue-merges .dt-detail:not([hidden]) .queue-merge-detail').textContent`),/Reviewer: approved/);
  await shot('390-details-dark');
  await ev(`document.querySelector('.queue-merges .dt-detail:not([hidden]) .queue-merge-detail button').click();true`);
  await waitFor(`!document.querySelector('.queue-merges .dt-detail:not([hidden])')`,'details dismissed');
  // Task #24826: a row added after the first paint shows without a page reload or the Refresh button.
  const readsBefore=await ev(`window.__mergeReads.length`);
  await ev(`window.__mergeExtra=[11];window.switchNavTab('tokens');true`);
  await ev(`window.switchNavTab('queue');true`);
  await waitFor(`!!document.querySelector('#queue-nav-list button[data-key^="deploy:"]')`,'the Deploys section again');
  await openMerges();
  await waitFor(`/Added later 11/.test(document.querySelector('#queue-tab-body').textContent)`,'row added after first paint shows on reopening Merges');
  assert.ok(await ev(`window.__mergeReads.length`)>readsBefore,'reopening read again');
  assert.equal(await ev(`[...document.querySelectorAll('.queue-merges button')].some(b=>b.textContent==='Reading…')`),false,'the reopening read is quiet');
  await ev(`window.__mergeExtra=[11,12];window.__clock30.forEach(f=>f());true`);
  await waitFor(`/Added later 12/.test(document.querySelector('#queue-tab-body').textContent)`,'row added after first paint shows on the 30 s clock');
  await ev(`window.__mergeExtra=[11,12,13];Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'));true`);
  await waitFor(`/Added later 13/.test(document.querySelector('#queue-tab-body').textContent)`,'row added after first paint shows when the tab is visible again');
  const decodedBefore=await ev(`window.__mergeDecoded`);
  await ev(`window.__same=document.querySelector('.queue-merges');window.__clock30.forEach(f=>f());true`);
  await waitFor(`window.__mergeDecoded>${decodedBefore}`,'the unchanged poll response decoded');
  await ev(framesJs(2)); // apply the decoded response and its layout before checking node identity
  assert.equal(await ev(`window.__same===document.querySelector('.queue-merges')`),true,'an unchanged read does not redraw');
  const beforePause=await ev(`window.__mergeReads.length`);
  await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'overload.js');m.noteResponse(503,'60');window.__clock30.forEach(f=>f());m._resetOverloadForTests();return true;})()`);
  assert.equal(await ev(`window.__mergeReads.length`),beforePause,'server overload pauses the Merges poller');
  const beforeHidden=await ev(`window.__mergeReads.length`);
  await ev(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});window.__clock30.forEach(f=>f());true`);
  assert.equal(await ev(`window.__mergeReads.length`),beforeHidden,'hidden tabs do not poll');
  assert.equal(await ev(`(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.querySelector('#queue-nav-list button[data-key^="resource:"]').click();return window.__clock30.has(window.__mergeClock);})()`),false,'leaving Merges stops its timer immediately');
  await ev(`window.__before30=new Set(window.__clock30.keys());true`);
  await openMerges();
  const mergeClocks=await ev(`[...window.__clock30.keys()].filter(id=>!window.__before30.has(id))`);
  assert.equal(mergeClocks.length,1,'opening Merges starts its timer');
  await ev(`window.switchNavTab('tokens');true`);
  // the Merges timer itself (another page, the Analytics one, may start its own 30 s clocks as it opens)
  assert.equal(await ev(`window.__clock30.has(${mergeClocks[0]})`),false,'leaving Queue stops the Merges timer');
  await ev(`window.switchNavTab('queue');true`);
  await waitFor(`!!document.querySelector('#queue-nav-list button[data-key^="deploy:"]')`,'the Deploys section after leaving Queues');
  await openMerges();
  await ev(`window.__mergeExtra=[];true`);
  await ev(`window.__customWords=true;[...document.querySelectorAll('.queue-merges button')].find(b=>b.textContent==='Refresh').click();true`);
  await waitFor(`/Queued/.test(document.querySelector('#queue-tab-body').textContent)`,'definition stage words');
  assert.match(await ev(`document.querySelector('#queue-tab-body').textContent`),/Delivery/);
  assert.match(await ev(`document.querySelector('#queue-tab-body').textContent`),/Unread/);
  assert.equal(await ev(`window.__mergeWrites.length`),0,'read only');
  assert.ok(await ev(`window.__mergeReads.some(u=>u==='/api/merges?queue=1')`),'configured queue used on refresh');
  assert.equal(await ev(`document.querySelectorAll('.queue-merges-hidden').length`),0,'no hidden line when nothing is hidden');
  for(const hidden of [12,1]){
   await ev(`window.__mergeHidden=${hidden};[...document.querySelectorAll('.queue-merges button')].find(b=>b.textContent==='Refresh').click();true`);
   if(!process.env.MERGES_BASELINE) await waitFor(`!!document.querySelector('.queue-merges .queue-merges-hidden')`,'hidden line');
   else await waitFor(`/Not landed yet/.test(document.querySelector('#queue-tab-body').textContent) && ![...document.querySelectorAll('.queue-merges button')].some(b=>b.textContent==='Reading…')`,'rows after refresh');
   for(const width of [1280,390]){
    await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
    await ev(`import((window.__coralStatic||'/static/')+'queue_tab.js').then(m=>m.drawQueueTab());true`);
    if(!process.env.MERGES_BASELINE) assert.equal(await ev(`document.querySelector('.queue-merges .queue-merges-hidden').textContent`),hidden===12?'12 approved before v2.1.29 are hidden.':'1 approved before v2.1.29 is hidden.','says how many are hidden and since which release');
    assert.equal(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),true,'hidden line does not overflow');
    if(hidden===12){await ev(`(document.querySelector('.queue-merges .queue-merges-hidden')||document.querySelector('.queue-merges').lastElementChild).scrollIntoView({block:'center'});true`);const seen=await ev(`(()=>{const l=document.querySelector('.queue-merges .queue-merges-hidden')||document.querySelector('.queue-merges').lastElementChild,r=l.getBoundingClientRect(),e=document.elementFromPoint(r.left+10,r.top+r.height/2);return {top:r.top,bottom:r.bottom,h:innerHeight,hit:!!e&&(e===l||l.contains(e)),hitCls:e&&e.className}})()`);if(!process.env.MERGES_BASELINE) assert.ok(seen.hit,'the hidden line can be scrolled clear of what covers it: '+JSON.stringify(seen));await ev(`document.querySelector('.queue-merges').lastElementChild.scrollIntoView({block:'center'});true`);await shot('hidden-line-'+width);}
   }
  }
  await ev(`window.__mergeHidden=0;[...document.querySelectorAll('.queue-merges button')].find(b=>b.textContent==='Refresh').click();true`);
  await waitFor(`!document.querySelector('.queue-merges .queue-merges-hidden') && /Not landed yet/.test(document.querySelector('#queue-tab-body').textContent)`,'hidden line gone when nothing is hidden');
  await ev(`window.__mergeMode='multiple';[...document.querySelectorAll('.queue-merges button')].find(b=>b.textContent==='Refresh').click();true`);
  // two merge queues: each is a row of the sidebar's Deploys section (task #24835), which picks the one read
  await ev(`(()=>{const f=window.fetch;window.fetch=(u,o={})=>new URL(String(u),location.href).pathname==='/api/merges/queues'?Promise.resolve(new Response(JSON.stringify({queues:[{id:1,name:'Merges'},{id:2,name:'Another queue'}]}),{status:200,headers:{'Content-Type':'application/json'}})):f(u,o);return import((window.__coralStatic||'/static/')+'queue_tab.js').then(m=>{m.showQueueTab();return true;});})()`);
  await waitFor(`[...document.querySelectorAll('[data-key="deploy:2"]')].some(b=>b.getClientRects().length)`,'multiple queues');
  assert.equal(await ev(`!!document.querySelector('.queue-merges select:not(.team-picker-native)')`),false,'no queue select on the page: the sidebar picks (the Team filter is the shared picker over a hidden select)');
  await ev(`[...document.querySelectorAll('[data-key="deploy:2"]')].find(b=>b.getClientRects().length).click();true`);
  await waitFor(`window.__mergeReads.some(u=>u==='/api/merges?queue=2') && ![...document.querySelectorAll('.queue-merges button')].some(b=>b.textContent==='Reading…')`,'queue selection read');
  await ev(`window.__mergeMode='error';[...document.querySelectorAll('.queue-merges button')].find(b=>b.textContent==='Refresh').click();true`);
  await waitFor(`/Not allowed/.test(document.querySelector('#queue-tab-body').textContent)`,'endpoint refusal');
  await ev(`window.__mergeMode='noqueue';[...document.querySelectorAll('.queue-merges button')].find(b=>b.textContent==='Refresh').click();true`);
  await waitFor(`/No merge queue yet/.test(document.querySelector('#queue-tab-body').textContent)`,'no implicit queue');
  await ev(`window.__mergeMode='empty';[...document.querySelectorAll('.queue-merges button')].find(b=>b.textContent==='Refresh').click();true`);
  await waitFor(`/No approved changes yet/.test(document.querySelector('#queue-tab-body').textContent)`,'empty state');
  if(process.env.MERGES_MOCK_PATH){
   const html=require('node:fs').readFileSync(process.env.MERGES_MOCK_PATH,'utf8');
   const tree=await Page.getFrameTree();await Page.setDocumentContent({frameId:tree.frameTree.frame.id,html});
   for(const width of [1280,390]) for(const theme of ['light','dark']){
    await Emulation.setDeviceMetricsOverride({width,height:1000,deviceScaleFactor:1,mobile:false});
    await ev(`(()=>{const app=document.querySelector('.app.w${width}.th-${theme}');if(!app)throw Error('mock scene missing');document.body.replaceChildren(app);app.style.borderRadius='0';return true;})()`);
    await shot('mock-'+width+'-'+theme);
    await Page.setDocumentContent({frameId:tree.frameTree.frame.id,html});
   }
  }
 }finally{await client.close();}
 console.log('queue_merges_browser: pass');
})().catch(e=>{console.error(e);process.exit(1);});
