const assert=require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const {openBoardPage}=require('./helpers/team_board');
const {removeBoards}=require('./helpers/board_cleanup');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect(); const shot=require('./helpers/scene_shots')(Page);
 const board='glossary-'+Date.now().toString(36), S="(window.__coralStatic||'/static/')";
 const api=(method,path,body)=>ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},${body?'body:'+JSON.stringify(JSON.stringify(body)):''}}).then(async r=>({status:r.status,body:await r.json().catch(()=>({}))}))`);
 try{
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD}); await seedNeedsDefaults(Page);
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','settings');
  assert.equal((await api('POST',`/api/board/${board}/subscribe`,{subscriber_id:'glossary-writer',job_title:'Glossary Writer'})).status,200);
  const content='The slice is ready. This slice passes the gate. MUST means fix before landing. `mutant` stays code. [golden](https://example.invalid) stays a link. release/vNEXT and @mover stay plain.';
  assert.equal((await api('POST',`/api/board/${board}/messages`,{subscriber_id:'glossary-writer',content})).status,200);
  await ev(`localStorage.setItem('coral.board.view','chat');true`);await openBoardPage(ev,waitFor,board);
  await waitFor(`document.querySelectorAll('#mb-messages .glossary-word').length>=3`,'board meanings',15000);
  assert.equal(await ev(`document.querySelectorAll('#mb-messages .glossary-word').length`),3,'first slice, gate and MUST only; code, links, paths and names skipped');
  assert.equal((await api('GET',`/api/board/${board}/messages/all`)).body[0].content,content,'stored text unchanged');
  for(const width of [1280,390])for(const theme of ['light','dark']){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)}; import(${S}+'glossary.js').then(m=>m.decorateBoardGlossary(document.getElementById('mb-messages'),{server:'local',board:${JSON.stringify(board)}}));true`);
   await waitFor(`document.querySelector('#mb-messages .glossary-word')`,'decorated post');
   await ev(`(()=>{const n=document.querySelector('#mb-messages .glossary-word');n.focus();if(!document.querySelector('.glossary-card'))n.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return true})()`);await waitFor(`document.querySelector('.glossary-card')`,'meaning card');
   assert.ok(await ev(`document.querySelector('.glossary-card').textContent.includes('One small part')`));
   assert.ok(await ev(`(()=>{const b=document.querySelector('.glossary-card').getBoundingClientRect();return b.left>=0&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1})()`),'card inside viewport');
   await shot(`glossary-card-${width}-${theme}`);
   if(width===1280){await client.Input.dispatchKeyEvent({type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});assert.equal(await ev(`!!document.activeElement?.closest('.glossary-card')`),true,'Tab reaches the card controls');}
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await waitFor(`!document.querySelector('.glossary-card')`,'Escape closes card');
   await ev(`Promise.resolve(window.showSettingsModal('glossary')).then(()=>true)`);await waitFor(`document.querySelector('#settings-glossary[data-loading=\"false\"]') && document.querySelectorAll('#settings-glossary .glossary-entry').length>=17`,'Glossary Settings');
   await shot(`glossary-settings-${width}-${theme}`);
   assert.ok(await ev(`document.getElementById('settings-glossary').scrollWidth<=document.getElementById('settings-glossary').clientWidth+1`),'Settings no horizontal scroll');
   await ev(`window.hideSettingsModal();true`);
  }
  // Edit through the actual Settings form, then remove through its confirmation.
  await ev(`Promise.resolve(window.showSettingsModal('glossary')).then(()=>true)`);
  await ev(`import(${S}+'glossary_settings.js').then(m=>m.openGlossary({server:'local',board:${JSON.stringify(board)}},null,'soak run')).then(()=>true)`);
  await waitFor(`document.querySelector('.glossary-editor [data-key="meaning"] input')`,'add word form');
  await ev(`(()=>{for(const [key,value] of [['meaning','A long check.'],['note','<img src=x onerror=alert(1)>']]){const n=document.querySelector('.glossary-editor [data-key="'+key+'"] input,.glossary-editor [data-key="'+key+'"] textarea');n.value=value;n.dispatchEvent(new Event('input',{bubbles:true}));} [...document.querySelectorAll('.glossary-editor button')].find(b=>b.textContent==='Save').click();return true})()`);
  await waitFor(`!document.querySelector('.glossary-editor')`,'word saved');
  let made=(await api('GET',`/api/board/${board}/glossary`)).body.words.find(w=>w.term==='soak run');assert.ok(made,'Settings adds a word');
  await ev(`import(${S}+'glossary_settings.js').then(m=>m.openGlossary({server:'local',board:${JSON.stringify(board)}},${made.id})).then(()=>true)`);
  await waitFor(`document.querySelector('.glossary-editor [data-key="meaning"] input')?.value==='A long check.'`,'edit word loaded');
  await ev(`(()=>{const n=document.querySelector('.glossary-editor [data-key="meaning"] input');n.value='A longer check.';n.dispatchEvent(new Event('input',{bubbles:true}));[...document.querySelectorAll('.glossary-editor button')].find(b=>b.textContent==='Save').click();return true})()`);
  await waitFor(`!document.querySelector('.glossary-editor')`,'edit saved');
  assert.equal((await api('GET',`/api/board/${board}/glossary/${made.id}`)).body.meaning,'A longer check.');
  await ev(`import(${S}+'glossary_settings.js').then(m=>m.openGlossary({server:'local',board:${JSON.stringify(board)}},${made.id})).then(()=>true)`);
  await waitFor(`document.querySelector('.glossary-editor')`,'edit for removal');
  await ev(`[...document.querySelectorAll('.glossary-editor button')].find(b=>b.textContent==='Remove word').click();true`);
  await waitFor(`document.getElementById('confirm-modal').style.display==='flex'`,'remove confirmation');
  await ev(`document.getElementById('confirm-modal-yes').click();true`);
  await waitFor(`document.querySelector('#settings-glossary[data-loading="false"]')&&!document.getElementById('settings-glossary').textContent.includes('soak run')`,'removed word');
  assert.equal((await api('GET',`/api/board/${board}/glossary/${made.id}`)).status,404);
  await ev(`window.hideSettingsModal();import(${S}+'glossary.js').then(m=>m.setMeanings(false));true`);await waitFor(`!document.querySelector('#mb-messages .glossary-word')`,'personal switch off');
  await ev(`import(${S}+'glossary.js').then(m=>m.setMeanings(true));true`);await waitFor(`document.querySelector('#mb-messages .glossary-word')`,'personal switch on');
  // Phone list rows remain undecorated; an opened item becomes readable.
  await ev(`(async()=>{const g=await import(${S}+'glossary.js'),r=document.createElement('article');r.id='glossary-phone-row';r.textContent='slice and gate';document.body.append(r);await g.decorateGlossary(r,{server:'local',board:${JSON.stringify(board)}});return true})()`);
  assert.equal(await ev(`document.querySelectorAll('#glossary-phone-row .glossary-word').length`),0);
  await ev(`(async()=>{const g=await import(${S}+'glossary.js');await g.decorateGlossary(document.getElementById('glossary-phone-row'),{server:'local',board:${JSON.stringify(board)}},{opened:true});return true})()`);
  assert.equal(await ev(`document.querySelectorAll('#glossary-phone-row .glossary-word').length`),2);
  // A row title keeps its Open control; meaning Tab stops are siblings, never nested controls.
  await ev(`(async()=>{const g=await import(${S}+'glossary.js'),r=document.createElement('article');r.id='glossary-button-row';const b=document.createElement('button');b.className='ir-name';b.textContent='slice and gate';r.append(b);document.body.append(r);await g.decorateGlossary(r,{server:'local',board:${JSON.stringify(board)}},{opened:true});return true})()`);
  assert.equal(await ev(`document.querySelectorAll('#glossary-button-row button button,#glossary-button-row button [tabindex]').length`),0,'no nested interactive controls');
  assert.equal(await ev(`document.querySelectorAll('#glossary-button-row > .glossary-focus').length`),2,'each meaning has a keyboard control outside the Open button');
  // The selected-word action sends one request to the post author, never an AI call.
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await ev(`(async()=>{const g=await import(${S}+'glossary.js'),r=document.createElement('article');r.id='glossary-inline';const a=document.createTextNode('release '),b=document.createElement('strong');b.textContent='branch';const next=document.createElement('button');next.id='after-meaning';next.textContent='After meaning';r.append(a,b,document.createTextNode(' release branch'),next);document.body.append(r);await g.decorateGlossary(r,{server:'local',board:${JSON.stringify(board)}},{opened:true});return true})()`);
  assert.equal(await ev(`document.querySelectorAll('#glossary-inline .glossary-word[tabindex]').length`),1,'one phrase and one Tab stop across inline formatting');
  await ev(`document.querySelector('#glossary-inline .glossary-word').focus();true`);
  for(let i=0;i<3;i++){await client.Input.dispatchKeyEvent({type:'rawKeyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await client.Input.dispatchKeyEvent({type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});}
  assert.equal(await ev(`document.activeElement.id`),'after-meaning','forward Tab exits the card and proceeds past its word');
  assert.equal(await ev(`!!document.querySelector('.glossary-card')`),false,'forward Tab closes the card without cycling');
  const msg=await api('POST',`/api/board/${board}/messages`,{subscriber_id:'glossary-writer',content:'The soak run is green.'});
  await openBoardPage(ev,waitFor,board);
  await waitFor(`document.querySelector('#mb-messages [data-message-id="${msg.body.id}"] .mb-message-body')`,'selected word post');
  await ev(`(()=>{const row=document.querySelector('#mb-messages [data-message-id="${msg.body.id}"]'),n=row.querySelector('.mb-message-body p').firstChild,r=document.createRange();r.setStart(n,4);r.setEnd(n,12);getSelection().removeAllRanges();getSelection().addRange(r);row.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));return true})()`);
  await waitFor(`document.querySelector('.glossary-selection button')`,'meaning request action');
  await ev(`document.querySelector('.glossary-selection button').click();true`);await waitFor(`!document.querySelector('.glossary-selection')`,'meaning request posted');
  const posts=(await api('GET',`/api/board/${board}/messages/all`)).body;
  assert.equal(posts.filter(p=>p.content.includes('Operator asks what')&&p.content.includes('soak run')).length,1,'one request reaches the author');
  // The actual task and goal pages share one first-use scope for title + body.
  const goal=await api('POST',`/api/board/${board}/goals`,{subscriber_id:'Operator',title:'Ship the slice',outcome:'The slice passes the gate.',done_when:'The gate is green.',driver:'glossary-writer'});assert.ok(goal.status<300,JSON.stringify(goal));
  const task=await api('POST',`/api/board/${board}/tasks`,{subscriber_id:'Operator',title:'Build the slice',body:'The slice passes the gate.',goal_id:goal.body.id,assigned_to:'glossary-writer'});assert.ok(task.status<300,JSON.stringify(task));
  await ev(`import(${S}+'task_navigation.js').then(m=>m.openTask(${JSON.stringify(board)},${task.body.id})).then(()=>true)`);
  await waitFor(`document.querySelectorAll('.team-task-page .glossary-word').length===2`,'actual task title/body meanings',15000);
  assert.deepEqual(await ev(`[...document.querySelectorAll('.team-task-page .glossary-word')].map(n=>n.textContent)`),['slice','gate']);
  await ev(`window.openTeamPage(${JSON.stringify(board)},{tab:'goals',item:${goal.body.id}});true`);
  await waitFor(`document.querySelector('#goals-detail-title .glossary-word')&&document.querySelector('.goals-facts .glossary-word')`,'actual goal title/body meanings',15000);
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});await Emulation.setTouchEmulationEnabled({enabled:false});
  await ev(`(async()=>{localStorage.setItem('coral-inbox-needs-show-tasks','true');localStorage.setItem('coral-inbox-group-mode','goal');const original=window.fetch;window.fetch=(u,o)=>{if(new URL(String(u),location.href).pathname==='/api/operator-asks')return Promise.resolve(Response.json([{id:2490801,kind:'ask',board:${JSON.stringify(board)},asker:'Glossary Writer',text:'Does this slice pass the gate?',at:new Date().toISOString(),goal_id:${goal.body.id},goal_title:'Ship the slice',task_id:${task.body.id},task_title:'Build the slice',buttons:[]}]));return original(u,o)};window.switchNavTab('hub-inbox');await import(${S}+'inbox_tab.js').then(m=>m.selectInboxTab('needs'));return true})()`);
  await waitFor(`document.querySelector('#group-table-view .nl-question')&&document.querySelector('#group-table-view .nl-task')`,'actual Needs you question and task rows',15000);
  await ev(`document.querySelector('#group-table-view .nl-task').scrollIntoView({block:'center'});true`);
  await waitFor(`document.querySelector('#group-table-view .nl-task .glossary-word')`,'visible Needs you task meaning',15000,`JSON.stringify({row:document.querySelector('#group-table-view .nl-task')?.outerHTML})`);
  await ev(`document.querySelector('#group-table-view .nl-question').scrollIntoView({block:'center'});true`);
  await waitFor(`document.querySelectorAll('#group-table-view .nl-question .glossary-word').length>=2`,'visible Needs you question meanings',15000,`JSON.stringify({row:document.querySelector('#group-table-view .nl-question')?.outerHTML})`);
  const accountProof=await ev(`(async()=>{const l=await import(${S}+'local_store.js'),g=await import(${S}+'glossary.js');l.setStoreOwner('aaaaaaaaaaaaaaaa');g.setMeanings(false);l.setStoreOwner('bbbbbbbbbbbbbbbb');const personal=g.meaningsOn();const r=document.createElement('article');r.id='glossary-forgotten';r.textContent='slice';document.body.append(r);await g.decorateGlossary(r,{server:'local',board:${JSON.stringify(board)}},{opened:true});r.querySelector('.glossary-word').focus();const opened=!!document.querySelector('.glossary-card');l.forgetAccountMemory();return {personal,opened,closed:!document.querySelector('.glossary-card'),plain:!r.querySelector('.glossary-word')}})()`);
  assert.deepEqual(accountProof,{personal:true,opened:true,closed:true,plain:true},'personal preference and popup text stay within the account');
  if(process.env.CORAL_GLOSSARY_MOCK_DIR){
   const {pathToFileURL}=require('node:url');const path=require('node:path');
   for(const width of [1280,390])for(const theme of ['light','dark'])for(const kind of ['card','settings']){
    await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
    await Page.navigate({url:pathToFileURL(path.join(process.env.CORAL_GLOSSARY_MOCK_DIR,`${kind}-${width}-${theme}.html`)).href});await Page.loadEventFired();
    await ev(`document.fonts.ready.then(()=>true)`);await shot(`glossary-mock-${kind}-${width}-${theme}`);
   }
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();
  }
  console.log('PASS glossary board first use, skip rules, focus/Escape cards, phone sheet/list rules, Settings, preference and unchanged stored text');
 }finally{await removeBoards(ev,[board]).catch(()=>{});await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
