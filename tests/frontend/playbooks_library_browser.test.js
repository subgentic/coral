// #26302: option B, local Playbooks after Asks, and the read-only file pages.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');
const shot = require('./helpers/browser_shot');
const own='/Users/sam/.coral/playbooks',repo='/Users/sam/Software/coral/.coral/playbooks';
const row=(name,i,folder,extra={})=>({id:'pb-'+String(i).padStart(24,'0'),name,folder,path:folder+'/'+name+'.yaml',file_label:folder===own?'Coral playbooks folder: '+name+'.yaml':'.coral/playbooks/'+name+'.yaml',group:folder===own?'This Coral':'Repository coral',order:i,state:'ready',source:'linear',match:{label:['agent-ready']},template:'coding-team',models:{'Lead Developer':'sonnet',Orchestrator:'opus','QA Engineer':'haiku'},rules:{level:'require',reviewers:1},workflow:{Level:'warn',Steps:[{Name:'plan',On:'task.create',Level:'require',Needs:{'task.goal':'present','task.body':'min_chars:20','task.acceptance':'present'}},{Name:'change',On:'task.submit_review',Level:'require',Needs:{'task.worktree':'present','task.evidence.pull_request':'link','task.evidence.commit':'sha'}},{Name:'review',On:'task.complete',Level:'require',Approvals:{Count:1}}]},notes:[],ask_count:12,last_ask:'2026-12-13T09:17:00',...extra});
const website='/Users/sam/Software/website/.coral/playbooks';
const rows=[row('incident',1,own,{source:'pagerduty',match:{severity:['sev1','sev2']},template:'bug-sweep',models:{Orchestrator:'opus','Bug Hunter':'sonnet'},workflow:{Level:'require',Steps:[{Name:'fix',On:'task.submit_review',Needs:{'task.evidence.commit':'sha'}},{Name:'review',On:'task.complete',Approvals:{Count:1}}]},ask_count:4,last_ask:'2026-12-11T09:17:00'}),row('triage',2,own,{source:'slack',match:{},template:'research-and-write-up',models:{},rules:{},workflow:null,ask_count:0}),row('feature',3,repo),row('hotfix',0,repo,{id:'pb-'+('9'.repeat(24)),state:'invalid',reason:'team.template: Coral has no team template named "codng-team".',order:0,template:'',ask_count:0}),row('docs-fix',4,website,{group:'Repository website',source:'github',match:{label:['docs','typo']},template:'docs-and-tests-catch-up',models:{Writer:'haiku'},notes:['A field is read but not enforced yet.'],workflow:{Level:'warn',Steps:[{Name:'review',On:'task.complete',Approvals:{Count:1}}]},ask_count:2,last_ask:'2026-12-09T09:17:00'})];
const FEATURE_TEXT="name: feature\nintake:\n  source: linear\n  match:\n    label: agent-ready\nteam:\n  template: coding-team\n  brief: \"Handle {{id}}: {{title}} ({{link}}). Context: {{text}}\"\n  models:\n    Orchestrator: opus\n    Lead Developer: sonnet\n    QA Engineer: haiku\n  capabilities:\n    QA Engineer:\n      allow: [file_read, \"shell:go test *\"]\n      deny: [file_write, git_write]\nworkflow:\n  level: warn\n  steps:\n    - name: plan\n      on: task.create\n      level: require\n      needs:\n        task.goal: set\n        task.body: { min_chars: 20 }\n        task.acceptance: present\n    - name: change\n      on: task.submit_review\n      level: require\n      needs:\n        task.worktree: recorded\n        task.evidence.pull_request: link\n        task.evidence.commit: sha\n    - name: review\n      on: task.complete\n      level: require\n      task.approvals: { count: 1 }";
const BAD_TEXT="name: hotfix\nintake:\n  source: linear\n  match:\n    label: hotfix\nteam:\n  template: codng-team\n  brief: \"Fix {{id}}: {{title}}\"";
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD+`;localStorage.setItem('coral-sidebar-width','250');`});
  await Page.addScriptToEvaluateOnNewDocument({source:`(() => {const real=window.fetch;window.fetch=(u,o)=>new URL(String(u),location.href).pathname==='/api/system/auth-status'?Promise.resolve(Response.json({strict_local_auth:true,password_set:true,authenticated:true})):real(u,o);})()`});
  const fullShot=async (state,width)=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;await ev(`Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{}))).then(()=>true)`);if(!['list','detail'].includes(state)){await shot(Page)('full-playbooks-'+state+'-'+width);return;}const selector=state==='detail'?'#playbook-detail':'.playbooks-list';const height=await ev(`Math.min(5000,Math.max(innerHeight,844,(document.querySelector(${JSON.stringify(selector)})?.scrollHeight||0)+300))`);await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile:width===390});await waitFor(`innerWidth===${width}&&innerHeight===${height}&&(${width}>639||(()=>{const n=document.querySelector('#phone-nav');return n&&n.getBoundingClientRect().height>0&&Math.abs(n.getBoundingClientRect().bottom-innerHeight)<2;})())`,'comparison viewport and bottom bar agree');await ev(`(()=>{for(let n=document.querySelector(${JSON.stringify(selector)});n;n=n.parentElement)n.scrollTop=0;return true;})()`);await shot(Page)('full-playbooks-'+state+'-'+width);};
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(()=>{const real=window.fetch;window.__pbRows=${JSON.stringify(rows)};window.__playbookWrites=[];window.__askReads=[];window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;if(p==='/api/intakes'){window.__askReads.push(String(u));return Promise.resolve(Response.json({asks:[{id:'in-0123456789ab',title:'Build the feature',playbook:'feature',playbook_file:'.coral/playbooks/feature.yaml',source:'linear',status:'running',created_at:'2026-12-13T09:17:00'}]}));}if(p.startsWith('/api/playbooks')){if(o.method&&o.method!=='GET')window.__playbookWrites.push([p,o.method]);if(window.__pbFail)return Promise.resolve(Response.json({error:'read failed'},{status:503}));const rows=window.__pbRows;const found=rows.find(x=>p==='/api/playbooks/'+x.id);return Promise.resolve(Response.json(found?{playbook:found,matching_total:4,text:found.state==='invalid'?${JSON.stringify(BAD_TEXT)}:${JSON.stringify(FEATURE_TEXT)},text_available:true,members:[{name:'Orchestrator',model:'opus',inherited:true},{name:'Lead Developer',model:'sonnet',inherited:true},{name:'Backend Dev',model:'sonnet',inherited:true},{name:'QA Engineer',model:'haiku',allow:['file_read','shell:go test *'],deny:['file_write','git_write']},...['Frontend Dev','Security Reviewer','UI Reviewer','QA Reviewer'].map(name=>({name,model:'sonnet',inherited:true}))],brief:'Handle {{id}}: {{title}} ({{link}}). Context: {{text}}',working_dir:'/Users/sam/Software/coral'}:{playbooks:rows,matching_total:4,own_folder:'${own}'}));}return real(u,o);};return true;})()`);
   await ev(`history.pushState(null,'','/automations/playbooks');window.dispatchEvent(new PopStateEvent('popstate'));true`);
   await waitFor(`!!document.querySelector('.playbooks-list')`,'Playbooks library');
   assert.match(await ev(`document.querySelector('.playbooks-list').textContent`),/incident[\s\S]*triage[\s\S]*feature[\s\S]*hotfix/);
   assert.match(await ev(`document.querySelector('.playbooks-list').textContent`),/Does not load/);assert.equal(await ev(`document.querySelectorAll('.pb-groups').length`),1,'one shared frame contains every folder');
   assert.match(await ev(`document.querySelector('.playbooks-list').textContent`),/Orchestrator opus · Lead Developer sonnet · QA Engineer haiku/,'model overrides keep the Orchestrator first even though JSON map keys are alphabetical');
   if(width===1280){const descriptions=await ev(`[...document.querySelectorAll('.pb-summary-top > .pb-muted')].map(n=>({text:n.textContent,width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height}))`);assert.ok(descriptions.every(n=>n.width>70&&n.height<60),'desktop descriptions retain a readable line width: '+JSON.stringify(descriptions));}
   await shot(Page)('playbooks-list-'+width);
   if(width===390){assert.equal(await ev(`getComputedStyle(document.querySelector('#phone-fab')).display`),'none','read-only library has no New FAB');assert.ok(await ev(`document.querySelector('.pb-toolbar h2').getBoundingClientRect().height>0`),'phone heading is visible');}
   if(width===390){const geometry=await ev(`(() => {const rect=s=>{const r=document.querySelector(s)?.getBoundingClientRect();return r?{x:r.x,y:r.y,w:r.width,h:r.height}:null;};const c=document.querySelector('.pb-toolbar .phone-library-controls');return {heading:rect('.pb-toolbar h2'),intro:rect('.pb-intro'),group:rect('.pb-group .group-head'),table:rect('.pb-table'),row:rect('.pb-table .dt-row'),tableClass:document.querySelector('.pb-table')?.className,tableMargin:getComputedStyle(document.querySelector('.pb-table')).margin,tablePadding:getComputedStyle(document.querySelector('.pb-table')).padding,emptyControls:!!c&&!c.childElementCount&&c.getBoundingClientRect().height>0};})()`);console.log('PHONE LAYOUT '+JSON.stringify(geometry));assert.equal(geometry.emptyControls,false,'no empty shared filter strip: '+JSON.stringify(geometry));assert.ok(geometry.heading.x>=12,'phone library heading retains its inset: '+JSON.stringify(geometry));}
   await ev(`document.querySelector('.pb-show select').value='invalid';document.querySelector('.pb-show select').dispatchEvent(new Event('change',{bubbles:true}));true`);
   await waitFor(`document.querySelectorAll('.playbooks-list .dt-row').length===1`,'invalid filter');
   await ev(`document.querySelector('.pb-show select').value='all';document.querySelector('.pb-show select').dispatchEvent(new Event('change',{bubbles:true}));true`);
   await waitFor(`document.querySelectorAll('.playbooks-list .dt-row').length===5`,'all playbooks return');
   const pos=await ev(`(()=>{const b=[...document.querySelectorAll('.playbooks-list .dt-primary')].find(b=>b.textContent.startsWith('feature')&&b.getClientRects().length);b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
   await client.Input.dispatchMouseEvent({type:'mousePressed',button:'left',clickCount:1,...pos});
   await client.Input.dispatchMouseEvent({type:'mouseReleased',button:'left',clickCount:1,...pos});
   await waitFor(`document.querySelector('#playbook-detail h2')?.textContent==='feature'`,'opened playbook');
   const detail=await ev(`document.querySelector('#playbook-detail').textContent`);for(const word of ['Team it starts','Task rules','Brief for the Orchestrator',"The file's text",'Copy path','Copy text','Required'])assert.ok(detail.includes(word),word);
   assert.deepEqual(await ev(`[...document.querySelectorAll('#playbook-detail .pb-panel > .pb-member:not(.pb-muted) b')].map(b=>b.textContent)`),['Orchestrator','Lead Developer','QA Engineer'],'explicit model and capability choices precede the other template members');
   assert.ok(await ev(`[...document.querySelectorAll('#playbook-detail .pb-rule .chip')].every(c=>c.getBoundingClientRect().width>20&&c.textContent==='Required')`),'rule level words stay visible on phones');
   await shot(Page)('playbooks-detail-'+width);
   if(width===390)assert.ok(await ev(`[...document.querySelectorAll('#playbook-detail .pb-link,#playbook-detail .pb-path button')].filter(b=>b.getClientRects().length).every(b=>b.getBoundingClientRect().height>=44)`),'phone detail actions keep 44px');
   await ev(`(()=>{const b=[...document.querySelectorAll('#playbook-detail .pb-link')].find(b=>b.textContent.startsWith('See its'));b.click();return true;})()`);
   await waitFor(`location.pathname==='/automations/asks'&&document.querySelector('.asks-list')?.textContent.includes('Build the feature')`,'see this playbook asks');
   assert.ok(await ev(`window.__askReads.some(u=>{const q=new URL(u,location.href).searchParams;return q.get('playbook')==='feature'&&q.get('file')==='.coral/playbooks/feature.yaml';})`),'asks narrowed on server before paging');
   await ev(`(()=>{const b=[...document.querySelectorAll('.asks-list .ask-link')].find(b=>/^(Playbook )?feature$/.test(b.textContent)&&b.getClientRects().length);b.click();return true;})()`);
   await waitFor(`document.querySelector('#playbook-detail h2')?.textContent==='feature'&&!document.querySelector('#playbook-detail').hidden`,'ask links to the file');
   if(width===390)await ev(`document.documentElement.setAttribute('data-theme','light');true`);
   await ev(`history.pushState(null,'','/automations/playbooks/pb-'+('9'.repeat(24)));window.dispatchEvent(new PopStateEvent('popstate'));true`);
   await waitFor(`document.querySelector('#playbook-detail h2')?.textContent==='hotfix'`,'invalid file');
   assert.match(await ev(`document.querySelector('#playbook-detail').textContent`),/This file does not load, so it takes no asks/);
   assert.ok(!await ev(`document.querySelector('#playbook-detail').textContent.includes('Team it starts')`));
   await shot(Page)('playbooks-invalid-'+width);await fullShot('invalid',width);
   await ev(`window.__pbRows=[];history.pushState(null,'','/automations/jobs');window.dispatchEvent(new PopStateEvent('popstate'));true`);
   await waitFor(`document.querySelector('#group-table-view')?.dataset.group==='automations:jobs'`,'leave library');
   await ev(`history.pushState(null,'','/automations/playbooks');window.dispatchEvent(new PopStateEvent('popstate'));true`);
   await waitFor(`document.querySelector('.playbooks-list')?.textContent.includes('No playbook yet.')`,'empty library');
   assert.match(await ev(`document.querySelector('.playbooks-list').textContent`),/How to write a playbook/);
   const guide=await ev(`(() => {
    const box=document.querySelector('.playbooks-list .empty-state');
    return {text:box.innerText,locations:[...box.querySelectorAll('dt')].map(label=>[label.textContent,label.nextElementSibling.querySelector('code')?.textContent]),
      copy:box.querySelector('dd .pb-path button')?.textContent,overflow:box.scrollWidth-box.clientWidth};
   })()`);
   assert.match(guide.text,/reusable YAML template/);
   assert.match(guide.text,/bug report/i);
   assert.match(guide.text,/bug-report\.yaml/);
   assert.deepEqual(guide.locations,[['Repository','.coral/playbooks/'],['Personal',own]]);
   assert.equal(guide.copy,'Copy path');
   assert.ok(guide.overflow<=1,'empty guide fits at '+width);
   await shot(Page)('playbooks-empty-'+width);await ev(`document.documentElement.setAttribute('data-theme','dark');true`);await fullShot('empty',width);
   await ev(`window.__pbFail=true;history.pushState(null,'','/automations/jobs');window.dispatchEvent(new PopStateEvent('popstate'));true`);
   await waitFor(`document.querySelector('#group-table-view')?.dataset.group==='automations:jobs'`,'leave before a failed read');
   await ev(`history.pushState(null,'','/automations/playbooks');window.dispatchEvent(new PopStateEvent('popstate'));true`);
   await waitFor(`document.querySelector('.playbooks-list')?.textContent.includes('The playbooks could not be read.')`,'failed read is not an empty library');
   assert.ok(!await ev(`document.querySelector('.playbooks-list').textContent.includes('No playbook yet.')`));
   assert.deepEqual(await ev(`window.__playbookWrites`),[],'read-only page sends no writes');
   // Full-height evidence is last: growing then shrinking a phone viewport mimics a keyboard.
   if(process.env.CORAL_SCREENSHOT_DIR){
    await ev(`window.__pbRows=${JSON.stringify(rows)};window.__pbFail=false;document.documentElement.setAttribute('data-theme','dark');history.pushState(null,'','/automations/jobs');window.dispatchEvent(new PopStateEvent('popstate'));true`);
    await waitFor(`document.querySelector('#group-table-view')?.dataset.group==='automations:jobs'`,'leave before full captures');
    await ev(`history.pushState(null,'','/automations/playbooks');window.dispatchEvent(new PopStateEvent('popstate'));true`);
    await waitFor(`document.querySelectorAll('.playbooks-list .dt-row').length===5`,'all files for full capture');
    await fullShot('list',width);
    await ev(`history.pushState(null,'','/automations/playbooks/pb-000000000000000000000003');window.dispatchEvent(new PopStateEvent('popstate'));true`);
    await waitFor(`document.querySelector('#playbook-detail h2')?.textContent==='feature'&&!document.querySelector('#playbook-detail').hidden`,'full detail capture');
    await fullShot('detail',width);
   }

  }
  if(process.env.CORAL_MOCK_DIR){for(const width of [1280,390]){await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});for(const state of ['list','detail','invalid','empty']){const {frameTree}=await Page.getFrameTree();await Page.setDocumentContent({frameId:frameTree.frame.id,html:fs.readFileSync(path.resolve(__dirname,'../..',process.env.CORAL_MOCK_DIR,state+'-'+width+'.html'),'utf8')});await waitFor(`document.fonts.status==='loaded'`,'approved reference font');await shot(Page)('mock-'+state+'-'+width);const height=await ev(`Math.min(5000,Math.max(844,document.querySelector('.page').scrollHeight))`);await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile:width===390});await shot(Page)('full-mock-'+state+'-'+width);await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});}}}
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
