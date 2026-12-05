// Render the real list pages against deterministic records for #24237 evidence.
// Baseline uses exactly these records on the released renderer; it is evidence,
// not a passing claim for the new modes.
const assert=require('node:assert/strict');
const {BASE}=require('../test_base');
const {coralReady,framesJs}=require('./wait');
const TP=require('./team_page');
const {removeBoards}=require('./board_cleanup');
const fixture=`(${function(){
 const real=window.fetch,J=b=>Promise.resolve(Response.json(b)),ago=h=>new Date(Date.now()-h*3600000).toISOString();
 const jobs=[{id:2,name:'Daily release summary',description:'Summarize the reviewed changes',cron_expr:'0 18 * * 1-5',timezone:'UTC',prompt:'Summarize the release',enabled:1,agent_type:'claude',repo_path:'/work/project',next_fire_at:ago(-12),consecutive_failures:0,last_run:{id:21,status:'completed',started_at:ago(2),finished_at:ago(1.9)}},{id:3,name:'Nightly checks',cron_expr:'0 2 * * *',timezone:'UTC',workflow_id:1,enabled:1,agent_type:'claude',repo_path:'/work/project',next_fire_at:ago(-8),consecutive_failures:1,last_run:{id:22,status:'failed',error_msg:'The checks need attention',started_at:ago(4),finished_at:ago(3.9)}}];
 const workflows=[{id:1,name:'Build and verify',description:'Build the app and run checks',enabled:true,step_count:2,repo_path:'/work/project',max_duration_s:3600,steps:[{name:'Build',type:'shell',command:'make build'},{name:'Checks',type:'shell',command:'make test'}],last_run:{id:31,status:'completed',started_at:ago(3),finished_at:ago(2.9)}}];
 const jobRuns=[{id:21,job_id:2,job_name:jobs[0].name,status:'completed',started_at:ago(2),finished_at:ago(1.9),scheduled_at:ago(2)},{id:22,job_id:3,job_name:jobs[1].name,status:'failed',error_msg:'The checks need attention',started_at:ago(4),finished_at:ago(3.9),scheduled_at:ago(4)}];
 const workflowRuns=[{id:31,workflow_id:1,workflow_name:workflows[0].name,status:'completed',trigger_type:'manual',started_at:ago(3),finished_at:ago(2.9)}];
 const skills=[{id:'1'.repeat(32),name:'release-notes',version:3,digest:'a'.repeat(64),description:'Write release notes from reviewed changes.',status:'approved',publisher_kind:'operator',file_count:2,has_scripts:false,created_at:ago(24),decided_at:ago(6)},{id:'2'.repeat(32),name:'review-database',version:1,digest:'b'.repeat(64),description:'Review a database migration.',status:'pending',publisher_kind:'agent',publisher_agent:'Backend Dev',publisher_team:'row-rollout',file_count:1,has_scripts:false,created_at:ago(3)}];
 const sessions=[{session_id:'rollout-chat-1',type:'agent',title:'Release review and follow-up',summary:'Check the keyboard and phone layouts.',agent_name:'Frontend Dev',display_name:'Frontend Dev',last_timestamp:ago(1),duration_sec:600,source_type:'claude',starred:false,archived:false,active:false,tags:[]},{session_id:'rollout-chat-2',type:'agent',title:'Shared row design',summary:'Use one set of row parts on each page.',agent_name:'Designer',display_name:'Designer',last_timestamp:ago(2),duration_sec:900,source_type:'claude',starred:false,archived:false,active:false,tags:[]}];
 const resources=[{name:'mac-heavy',slots:1,machine:'Mac',max_lease_seconds:3600,holders:[{id:11,agent:'Frontend Dev',priority:2,note:'Browser layout checks',enqueued_at:ago(0.3),granted_at:ago(0.25),lease_until:ago(-0.5)}],queue:[{id:12,agent:'QA Engineer',priority:2,note:'Review the release',enqueued_at:ago(0.1),place:1}]}];
 window.fetch=(u,o={})=>{const url=new URL(String(u&&u.url||u),location.href),p=url.pathname,get=!o.method||o.method==='GET';if(!get)return real(u,o);
  if(p==='/api/scheduled/jobs')return J({jobs});
  if(/^\/api\/scheduled\/jobs\/\d+\/runs$/.test(p))return J({runs:jobRuns,total:2});
  if(p==='/api/scheduled/runs/recent')return J({runs:jobRuns});
  if(p==='/api/workflows')return J({workflows});
  if(p==='/api/workflows/runs/recent'||/^\/api\/workflows\/\d+\/runs$/.test(p))return J({runs:workflowRuns,total:1});
  if(/^\/api\/workflows\/\d+$/.test(p))return J(workflows[0]);
  if(p==='/api/automations/runs')return J({runs:[...jobRuns.map(run=>({...run,kind:'job'})),...workflowRuns.map(run=>({...run,kind:'workflow'}))],total:3,next_cursor:''});
  if(p==='/api/operator-asks')return J([{kind:'ask',id:101,board:window.__proofTeam||'row-rollout',text:'Ship the release after the checks pass?',subscriber_id:'Backend Dev',asker:'Backend Dev',at:ago(0.5)}]);
  if(p==='/api/activity')return J({actions:[{id:1,team:'row-rollout',at:ago(0.5),action:'answer',item_kind:'question',item_id:'100',title:'Keep the same keyboard shortcuts?',asker:'Backend Dev',note:'Yes, keep the current shortcuts.',source:'local'}],check:{intact:true,rows:1}});
  if(p==='/api/saved')return J({open:1,done:0,items:[{id:11,kind:'board',ref:'row-rollout',key:'5',title:'Backend Dev',snippet:'Keep the sort, selection and focus when the row mode changes.',team:'row-rollout',saved_at:ago(0.5)}]});
  if(p==='/api/servers')return J({servers:[{id:'row-remote',label:'Build computer',online:true,access_mode:'view',local_mode:'launch',last_seen:ago(0.1)}]});
  if(p==='/api/resources')return J({resources});
  if(p==='/api/skills')return J({skills:url.searchParams.has('status')?skills.filter(s=>s.status===url.searchParams.get('status')):skills});
  if(p==='/api/sessions/history/counts')return J({all:2,group:0,notes:0,active:0,starred:0,archived:0,by_agent_type:{claude:2},tags:[]});
  if(p==='/api/sessions/history'){const rows=url.searchParams.get('type')==='group'?[{session_id:'board:row-rollout-preview',type:'group',title:'row-rollout-preview',board_label:'Row rollout preview',source_type:'board',message_count:4,subscriber_count:2,last_timestamp:ago(1)}]:sessions;return J({sessions:rows,total:rows.length,page:1,page_size:50});}
  if(/^\/api\/board\/[^/]+\/tasks\/1$/.test(p))return real(u,o).then(async r=>{const task=await r.json();return Response.json({...task,blocked_by:[{task_id:2,title:'Check the Settings dialog',status:'pending',assigned_to:'Backend Dev',satisfied:false}],follow_ups:[{id:3,title:'Review the filter',status:'pending',assigned_to:'Backend Dev'}]});});
  if(p.endsWith('/workers'))return J({workers:[{name:'UI reviewer',agent_type:'claude',runs_as:'Claude',role:'Reviewer',purpose:'Check layouts and keyboard behavior',cached:true}],max:12,launched:{}});
  if(p.endsWith('/knowledge'))return J({exists:true,index:'# Shared release knowledge\n\nKeep every view consistent.',index_updated_at:ago(2),agents:[{name:'Backend Dev',content:'# Testing notes\n\nRun the checks before review.',updated_at:ago(3)}]});
  if(p.endsWith('/branches'))return J({available:true,repos:[{path:'/work/project',base:'main',remote:{host:'github.com',owner:'example',name:'project'},worktrees:[{branch:'feature/shared-rows',head:'abcd1234',ahead:2,behind:0,changed:1,untracked:0,agents:[]},{branch:'main',head:'def56789',ahead:0,behind:0,changed:0,untracked:0,agents:[]}]}]});
  if(p==='/api/cloud/status')return J({state:'connected',hub_url:'https://hub.example.test',server_id:'row-local'});
  if(p.endsWith('/cross-team-state'))return J({linkable:true,links:[{server_id:'peer',team_id:'b-aaaaaaaaaa',team_label:'Release documentation',server_label:'Build computer'}],links_out:[]});
  return real(u,o);
 };
}.toString()})()`;
module.exports=async function pages(h){
 const {Page,Emulation,ev,waitFor,install}=h,shot=require('./scene_shots')(Page,'row-pages'),before=process.env.CORAL_ROW_BEFORE==='1',team='row-rollout-preview',only=(process.env.CORAL_ROW_ONLY||'').split(',').filter(Boolean);
 const wanted=name=>!only.length||only.includes(name);
 h.client.Runtime.consoleAPICalled(e=>{if(e.type==='error')console.error('Page error:',...(e.args||[]).map(a=>a.description||a.value));});
 await Page.addScriptToEvaluateOnNewDocument({source:fixture});
 const capture=async(name,selector,width)=>{
  if(!wanted(name))return;
  await waitFor(`(()=>{const a=[...document.querySelectorAll(${JSON.stringify(selector)})];return a.some(n=>n.getClientRects().length)})()`,name+' rows',15000);
  if(!before&&name!=='appearance')await waitFor(`(()=>{const a=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(n=>n.getClientRects().length);return a.length&&a.every(n=>n.matches('.ir-mode-row')||n.closest('.dt-row-modes,.dt-number-modes'));})()`,name+' modes',10000);
  await ev(`document.fonts.ready`);await ev(framesJs(3));
  for(const theme of ['dark','light'])for(const mode of ['normal','compact']){
   await ev(`document.documentElement.dataset.theme='${theme}';document.documentElement.dataset.rowSize='${mode}';window.dispatchEvent(new CustomEvent('coral:row-size',{detail:{size:'${mode}'}}))`);await ev(framesJs(3));
   if(!before&&name==='docs'&&mode==='normal'){const bar=await ev(`(()=>{const b=document.querySelector('.dt-row-modes .dt-sortbar'),s=b?.querySelector('select'),c=s&&getComputedStyle(s);return {gap:b&&parseFloat(getComputedStyle(b).gap),border:c?.borderTopStyle,pad:c&&parseFloat(c.paddingLeft),height:s?.getBoundingClientRect().height}})()`);assert.ok(bar.gap>=8&&bar.border==='solid'&&bar.pad>0&&bar.height>=32,'Docs sort controls are spaced and styled: '+JSON.stringify(bar));}
   const overflow=await ev(`document.documentElement.scrollWidth-innerWidth`);assert.ok(overflow<=1,name+' fits '+width+'/'+theme+'/'+mode+': '+overflow);
   const count=await ev(`document.querySelectorAll(${JSON.stringify(selector)}).length`);assert.ok(count>0,name+' keeps its rows');await shot(name+'-'+width+'-'+theme+'-'+mode);
  }
  if(name==='team-tasks'&&width===390)require('node:fs').writeFileSync(require('node:path').join(process.env.CORAL_SCREENSHOT_DIR,'phone-task-measure.json'),JSON.stringify(await ev(`(()=>{const r=document.querySelector('.tasks-row'),t=r.querySelector('.ir-title').getBoundingClientRect(),n=r.querySelector('.ir-time'),b=n.getBoundingClientRect(),s=getComputedStyle(n);return {title:t.top,time:b.top,row:r.getBoundingClientRect().top,position:s.position,top:s.top,margin:s.marginTop,parent:r.querySelector('.ir-side').getBoundingClientRect().top,offset:n.offsetParent?.className}})()`)));
  console.log('Captured '+name+' '+width);
 };
 try{
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   const open=async path=>{await Page.navigate({url:BASE+path});await Page.loadEventFired();await install();await coralReady(ev);};
   for(const [name,path,selector]of [
    ['jobs','/automations/jobs','#group-table-view .dt-row'],['workflows','/automations/workflows','#group-table-view .dt-row'],['failed-runs','/automations/failed','#group-table-view .dt-row'],['recent-runs','/automations/recent','#group-table-view .dt-row'],['queue','/queue','#queue-tab-body .dt-row'],['skills','/skills','#skills-view .dt-row'],['job-runs','/automations/jobs/2','.dt-row'],['workflow-steps-and-runs','/automations/workflows/1','.dt-row'],['inbox-chats','/inbox/chats/all','#group-table-view .dt-row'],
   ]){if(!wanted(name))continue;await open(path);await capture(name,selector,width);}
   await open('/');await ev(`window.switchNavTab('history');true`);await capture('history','.dt-row',width);
   await open('/docs');await waitFor(`!!document.querySelector('#docs-nav-list [data-doc]')`,'Docs topics');await ev(`import((window.__coralStatic||'/static/')+'sidebar_groups.js').then(m=>m.openFirstGroupTable('docs'))`);await capture('docs','.dt-row',width);
   await open('/');await ev(`T.state.hub=true;T.state.servers=[{id:'local',label:'This computer',local:true,status:'online'},{id:'row-remote',label:'Build computer',status:'online',address:'10.0.0.12'}];window.switchNavTab('servers');true`);await capture('computers','#servers-view .dt-row',width);
   for(const [name,group,sel]of [['needs','needs','.nl-row'],['activity','activity','.al-row'],['saved','saved','.saved-ledger .ir-row']]){
    await open('/');await ev(`window.switchNavTab('hub-inbox');true`);await ev(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('${group}'))`);await capture(name,sel,width);
   }
   await open('/');await TP.install(ev);await TP.seed(ev,team);await ev(`window.__proofTeam='${team}';true`);
   await ev(`window.switchNavTab('hub-inbox');true`);await ev(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('chats-group'))`);await capture('inbox-teams','.tl-row',width);
   for(const [name,tab,selector]of [['team-needs','needs','.nl-row'],['team-tasks','tasks','.tasks-row'],['team-agents','agents','.agents-row'],['team-knowledge','knowledge','.knowledge-rows .ir-row'],['team-branches','branches','.branches-row'],['team-linked','linked','.team-links-list .ir-row']]){
    await ev(`window.openTeamPage(${JSON.stringify(team)},{tab:${JSON.stringify(tab)}});true`);await capture(name,selector,width);
    if(tab==='agents'&&wanted('workers')){await waitFor(`!!document.querySelector('.team-workers .dt-row')`,'worker');await ev(`document.querySelector('.team-workers').scrollIntoView({block:'center'});true`);await capture('workers','.team-workers .dt-row',width);}
   }
   if(wanted('task-linked')){await ev(`window.openTeamPage('${team}',{tab:'tasks',item:1});true`);await waitFor(`!!document.querySelector('.team-task-linked .ir-row')`,'linked task rows');await ev(`document.querySelector('.team-task-linked').scrollIntoView({block:'center'});true`);await capture('task-linked','.team-task-linked .ir-row',width);}
   if(wanted('appearance')){await ev(`window.showSettingsModal('general');true`);await waitFor(`!!document.querySelector('#settings-general-rows [data-key=text_size]')`,'Appearance');await capture('appearance','#settings-general-rows [data-key=text_size]',width);}
  }
 }finally{await removeBoards(ev,[team]).catch(()=>{});}
 console.log('PASS real page capture matrix '+(before?'baseline':'new modes'));
};
