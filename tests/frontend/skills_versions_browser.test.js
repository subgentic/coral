// #13580: one row per publisher/name, latest approved plus a pending approval entry; full history in detail.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
const row=(version,status,publisher='Designer')=>({id:(publisher==='Designer'?String(version):'b').repeat(32),name:'testing-on-the-mac-mini',version,status,digest:String(version).repeat(64),description:`${publisher} description v${version}`,publisher_kind:'agent',publisher_agent:publisher,publisher_team:'alpha',has_scripts:false,not_reviewable:false,file_count:1,used_by:publisher==='Designer'?['red','blue']:[],created_at:`2026-11-0${version}T10:00:00Z`,decided_at:status==='approved'?`2026-11-0${version}T11:00:00Z`:''});
const ROWS=[row(5,'rejected'),row(4,'pending'),row(3,'approved'),row(2,'approved'),row(1,'approved'),row(2,'approved','Other publisher')];
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const list=()=>ev(`[...document.querySelectorAll('#skills-view tbody tr')].map(r=>r.textContent)`);
 const show=()=>ev(`import((window.__coralStatic||'/static/')+'skills_tab.js').then(m=>m.showSkillsTab()).then(()=>true)`);
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  await ev(`(()=>{window.__detailGets=[];const real=window.fetch,rows=${JSON.stringify(ROWS)},json=b=>Promise.resolve(new Response(JSON.stringify(b),{status:200,headers:{'Content-Type':'application/json'}}));window.fetch=(u,o)=>{const p=new URL(String(u),location.href);if(p.pathname==='/api/skills')return json({skills:rows.filter(r=>!p.searchParams.get('status')||r.status===p.searchParams.get('status'))});const hit=rows.find(r=>p.pathname==='/api/skills/'+r.id);if(hit){window.__detailGets.push(hit.id);return json({skill:hit,files:[{path:'SKILL.md',size:20,kind:'instructions',sha256:'f'.repeat(64)}],contents:{'SKILL.md':'Instructions for version '+hit.version},warnings:[],hosts:[]});}return real(u,o);};return true;})()`);
  await ev(`window.switchNavTab('skills');true`);
  await show();
  await waitFor(`document.querySelector('#skills-view tbody tr')`,'skills list');
  // the approval rule stays one press away with skills listed (#16211, Security on #15838): behind the (i) after the title since task #24527 (the Operator 12-05), at 1280 and at 390
  const note=()=>ev(`(()=>{const b=document.querySelector('#skills-view .page-header .ainfo-btn');if(!b||!b.getClientRects().length)return '';b.click();const m=document.querySelector('.ainfo-modal');const t=m?m.querySelector('.ainfo-body').textContent:'';m?.querySelector('.ainfo-x')?.click();return t;})()`);
  const shotN=async n=>{if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/'+n+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}};
  assert.match(await note(),/A skill an agent publishes waits here until you approve it; one you import is approved at once\./,'1280: the approval rule is shown with skills listed');
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await waitFor(`!!document.getElementById('phone-library-more')`,'390: More is shown'); await ev(`document.getElementById('phone-library-more').click()`); await waitFor(`!document.getElementById('phone-library-more-menu').hidden`,'390: More opens'); await ev(`[...document.querySelectorAll('#phone-library-more-menu button')].find(b=>/About Skills/.test(b.textContent)).click()`); await waitFor(`!!document.querySelector('.ainfo-modal')`,'390: About Skills opens'); const phoneNote=await ev(`document.querySelector('.ainfo-body').textContent`); await ev(`document.querySelector('.ainfo-x').click()`); assert.match(phoneNote,/A skill an agent publishes waits here until you approve it; one you import is approved at once\./,'390: the approval rule is behind the (i)');await shotN('skills-390');
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/skills-1280.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
  assert.equal((await list()).length,2,'one row per skill and publisher');
  const texts=await list();assert.ok(texts.some(t=>t.includes('Designer description v3')&&t.includes('v3')&&t.includes('Approved')&&t.includes('v4 waiting')),JSON.stringify(texts));
  assert.ok(texts.some(t=>t.includes('Other publisher description v2')), 'same name from another publisher stays separate');
  assert.ok(texts.some(t=>t.includes('Designer description v3')&&t.includes('red, blue')),'the list names the teams that use the skill (#15383): '+JSON.stringify(texts));
  assert.ok(texts.some(t=>t.includes('Other publisher description v2')&&!t.includes('red')),'a skill no team uses names none');
  await ev(`document.querySelector('#skills-view .dt-sort[data-key=version]').click();true`);
  assert.match((await list())[0],/Other publisher/,'version ascending sorts the displayed approved versions');
  await ev(`document.querySelector('#skills-view .dt-sort[data-key=version]').click();true`);
  assert.match((await list())[0],/Designer description v3/,'version descending works');
  assert.equal(await ev(`[...document.querySelectorAll('#skills-view button')].find(b=>b.textContent==='v4 waiting').getAttribute('aria-label')`),'v4 waiting: review version 4 of testing-on-the-mac-mini');
  // the viewport went back from 390 to 1280 above: the table is laid out unfolded on its next resize pass, and until then the pending button's cell is display:none (Tab skips it, to the next row's link: 1 in 20 on a loaded machine, #19525)
  await waitFor(`[...document.querySelectorAll('#skills-view button')].some(b=>b.textContent==='v4 waiting'&&b.getClientRects().length>0)`,'the table is unfolded again at 1280: the pending button is shown');
  await ev(`(()=>{const b=[...document.querySelectorAll('#skills-view button')].find(b=>b.textContent==='v4 waiting');b.closest('tr').querySelector('.dt-primary').focus();window.__detailGets=[];return true;})()`);
  await client.Input.dispatchKeyEvent({type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await client.Input.dispatchKeyEvent({type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await ev(`document.activeElement.textContent`),'v4 waiting','Tab order is row then pending button');
  await ev(`[...document.querySelectorAll('#skills-view button')].find(b=>b.textContent==='v4 waiting').click();true`);
  await waitFor(`document.querySelector('#skills-view h2')?.textContent.includes('version 4')`,'pending version detail');
  assert.deepEqual(await ev(`window.__detailGets`),['4'.repeat(32)],'pending click opens only the pending version, not the row');
  assert.match(await ev(`document.querySelector('#skills-view .skills-used-by').textContent`),/^Used by red, blue$/,'the skill\'s own page says which teams use it');
  assert.ok(await ev(`[...document.querySelectorAll('#skills-view button')].some(b=>b.textContent==='Approve')`),'pending approval remains actionable');
  await ev(`document.querySelector('#skills-view .skills-history').open=true;true`);
  const history=await ev(`[...document.querySelectorAll('#skills-view .skills-history button')].map(b=>b.textContent)`);
  assert.equal(history.length,5,'all versions of only this publisher in history');
  await ev(`[...document.querySelectorAll('#skills-view .skills-history button')].find(b=>/^v1 /.test(b.textContent)).click();true`);
  await waitFor(`document.querySelector('#skills-view h2')?.textContent.includes('version 1')`,'older version opened');
  assert.match(await ev(`document.querySelector('.skills-file-text').textContent`),/version 1/);
  await show();
  await ev(`document.querySelector('#skills-show-menu [data-filter="pending"]').click();true`); // the Show menu (task #24554: it was a select)
  await waitFor(`document.querySelectorAll('#skills-view tbody tr').length===1`,'pending filter');assert.match((await list())[0],/v4/);
  await ev(`document.querySelector('#skills-show-menu [data-filter=""]').click();true`);
  await waitFor(`document.querySelectorAll('#skills-view tbody tr').length===2`,'all filter');
  await ev(`import((window.__coralStatic||'/static/')+'skills_tab.js').then(m=>m.filterSkills('other publisher'))`);
  assert.equal((await list()).length,1,'search still filters grouped rows');assert.match((await list())[0],/Other publisher/);
  console.log('PASS grouped skills: latest approved, pending action, publisher isolation, history and search/filter');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
