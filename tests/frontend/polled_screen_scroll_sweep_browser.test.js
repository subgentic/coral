// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// cdp-manual: a diagnostic: 60 s untouched on each of about 40 polled screens at two widths (over an hour, past the cdp-pool cap); run it one screen at a time, each under the cap (task #27953): SCROLL_SWEEP_SCREEN=<Queue|Agents|Inbox|Chats|Board|Team|Automations> (Chats: the Inbox chat folders, split from Inbox to stay under the cap, task #28057) with --only polled_screen_scroll_sweep --timeout 2400 (task #25228)
// cdp-timeout: 6000
// #25228: diagnostic sweep. Each populated screen is left untouched for 60s at both widths.
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');
const { removeBoards } = require('./helpers/board_cleanup');
const TEAM = "redraw-sweep" + __boardRun;
const FIXTURE = `(() => {
 window.__linkedSweep=location.pathname.endsWith('/linked');
 const at=Date.now(), iso=n=>new Date(at+n).toISOString(), many=f=>Array.from({length:40},(_,i)=>f(i));
 window.__qaSeed=many(i=>({name:'Builder '+i,prefix:'A',n:1,sleeping:false,session_id:'sweep-'+i,board_project:'redraw-sweep${__boardRun}'}));
 const resources=many(i=>({name:'computer-'+i,slots:2,machine:'Build computer '+i,holders:[{id:i*10+1,agent:'Builder '+i,note:'Run tests',granted_at:iso(-180000),lease_until:iso(900000)}],queue:[{id:i*10+2,agent:'Reviewer '+i,place:1,enqueued_at:iso(-240000)}]}));
 resources[0].queue=many(i=>({id:10000+i,agent:'Waiting reviewer '+i,place:i+1,enqueued_at:iso(-240000-i*1000)}));
 const rows=many(i=>({task_id:1000+i,title:'Approved change '+i,board:'redraw-sweep${__boardRun}',author:'Builder',requested_by:{name:'Builder',operator:false},reviewers:[{name:'Reviewer',verdict:'approved',at:iso(-3600000)}],approved_at:iso(-3600000),approved_head:'abcdef0123456789'.repeat(3).slice(0,40),landed:{state:'no',error:''},release:{state:'next',version:'v2.1.34'}}));
 const meters=many(i=>({name:'Budget '+i,scope:'all',scope_kind:'all',per:'day',amount:1000000,unit:'tokens',used:300000,share:30,stage:'running',period:{key:'today',word:'today'},boards:[],told:[]}));
 const spend={name:'Daily budgets',description:'Model tokens per day',teams:[],movers:[],words:{},budgets:meters.map(m=>({name:m.name,scope:m.scope,per:m.per,amount:m.amount,unit:m.unit})),stages:[{key:'running'},{key:'told',at:80,do:'tell_orchestrator'}],reset:'period',meters,held:many(i=>({who:'Writer '+i,team:'redraw-sweep${__boardRun}',state:'provider_limit',what:'Waiting for provider',reset_at:iso(7200000),since:iso(-3600000)})),records:many(i=>({id:i+1,queue:'Daily budgets',budget:'Budget '+i,kind:'told',period:'today',board:'redraw-sweep${__boardRun}',amount:820000,at:iso(-3600000)}))};
 const jobs=many(i=>({id:i+1,name:'Build job '+i,description:'',timezone:'UTC',agent_type:'claude',repo_path:'/work/project',base_branch:'main',prompt:'Check the change',enabled:1,max_duration_s:3600,cleanup_worktree:0,flags:'',consecutive_failures:0,cron_expr:'0 2 * * *',next_fire_at:iso(72000000),last_run:{id:i+1,status:i%2?'failed':'running',started_at:iso(-3600000),finished_at:i%2?iso(-3500000):null}}));
 const workflows=many(i=>({id:i+1,name:'Test workflow '+i,description:'Build and test',enabled:true,step_count:1,max_duration_s:3600,repo_path:'/work/project',created_at:iso(-86400000),steps:[{name:'Test',type:'shell',command:'npm test'}],last_run:jobs[i].last_run}));
 const runs=many(i=>({id:i+1,kind:'job',job_id:i+1,job_name:'Build job '+i,name:'Build job '+i,status:i%2?'failed':'running',trigger_type:'manual',started_at:iso(-3600000),finished_at:i%2?iso(-3500000):null,error_msg:i%2?'Tests failed':'',session_id:'sweep-'+i}));
 const artifacts=many(i=>({id:String(i+1).padStart(64,'0'),name:'Report '+i+'.md',media_type:'text/markdown',size:1000,created_at:iso(-3600000-i*1000),task_id:i+1,task_title:'Check the change',source:'task',uri:'coral://artifacts/'+String(i+1).padStart(64,'0'),available:true,inline:false,reference_count:1,board_id:'redraw-sweep${__boardRun}',team:'redraw-sweep${__boardRun}',starred:true}));
 window.__sweepReads={};const real=window.fetch.bind(window);window.fetch=(u,o={})=>{const url=new URL(String(u),location.href),p=decodeURIComponent(url.pathname);window.__sweepReads[p]=(window.__sweepReads[p]||0)+1;window.__sweepLastRead=performance.now();
 if(p==='/api/cloud/status'&&window.__linkedSweep)return Promise.resolve(new Response(JSON.stringify({state:'connected',server_id:'sweep-local',hub_url:'https://hub.example.test'}),{headers:{'Content-Type':'application/json'}}));
 const J=x=>Promise.resolve(new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}}));
 if(p==='/api/resources')return J({resources});
 if(p==='/api/resource-spread')return J({boxes:many(i=>({box:'Computer '+i,slots:2,held:1,runs:14,test_runs:12,by_kind:{'go test':9}})),boxes_used:40,long_waits:[],fallbacks:[],setup_faults:0,accepted_boxes:true,accepted_waits:true,accepted_falls:true});
 if(p==='/api/board/redraw-sweep${__boardRun}/status')return J({agents:many(i=>({name:'Builder '+i,subscriber_id:'Builder '+i,agent_type:'claude',availability:'available',available:true,reason:'',tasks:[]})),summary:{total:40,available:40}});
 if(p==='/api/teams/detail/redraw-sweep${__boardRun}/knowledge')return J({exists:true,created_at:iso(-3600000),agents:many(i=>({name:'Builder '+i,content:'# Finding '+i+'\\nThe test findings.',updated_at:iso(-3600000)}))});
 if(p==='/api/board/redraw-sweep${__boardRun}/branches')return J({repos:[{remote:{host:'github.com',owner:'acme',name:'app'},base:'main',worktrees:many(i=>({branch:'feature-'+i,head:'abcdef',ahead:2,behind:0,changed:3,untracked:0}))}]});
 if(p==='/api/board/redraw-sweep${__boardRun}/cross-team-state')return J({status:{state:'ready',text:'Linked'},linkable:true,links:many(i=>({server_id:'srv-'+i,server_label:'Computer '+i,team_id:'b-team'+i,team_label:'Linked team '+i,refreshed:iso(-3600000)})),links_out:[]});
 if(p==='/api/merges/queues')return J({queues:[{id:1,name:'Main changes'}]});
 if(p==='/api/merges')return J({queue:{id:1,name:'Main changes',repository:{name:'coral',branch:'main',available:true,reason:''}},queues:[{id:1,name:'Main changes'}],next_version:'v2.1.34',releases:[{state:'next',version:'v2.1.34',count:40}],rows,capped:false});
 if(p==='/api/spend-queues')return J({queues:[spend]});if(p==='/api/spend-queues/Daily budgets')return J(spend);
 if(p==='/api/intakes')return J({asks:many(i=>({id:i+1,title:'Requested change '+i,status:'running',source:'api',ext_id:'change-'+i,team:'redraw-sweep${__boardRun}',goal_id:i+1,goal_title:'Sweep goal '+i,tasks_total:4,tasks_done:1,created_at:iso(-3600000)})),running:40});
 if(p==='/api/scheduled/jobs')return J({jobs});if(p==='/api/workflows')return J({workflows});
 if(p==='/api/automations/runs'){const result=url.searchParams.get('result');const list=runs.filter(r=>!result||r.status===result);return J({runs:list,total:list.length,has_more:false});}
 if(p==='/api/activity')return J({actions:many(i=>({id:i+1,at:iso(-3600000-i*1000),team:'redraw-sweep${__boardRun}',action:'answer',item_kind:'question',item_id:String(i+1),title:'Approve change '+i+'?',note:'yes',source:'dashboard'})),check:{intact:true,rows:40}});
 if(p==='/api/sessions/history/counts')return J({all:40,group:40,notes:40,active:40,starred:40,archived:40,by_agent_type:{claude:40},tags:[]});
 if(p==='/api/sessions/history'&&url.searchParams.get('type')==='group')return J({sessions:many(i=>({session_id:'board:sweep-team-'+i,type:'group',title:'Sweep team '+i,board_project:'sweep-team-'+i,last_timestamp:iso(-3600000-i*1000),message_count:12})),total:40});
 if(p==='/api/sessions/history')return J({sessions:many(i=>({session_id:'history-'+i,type:'agent',title:'Chat about change '+i,summary:'Check the change',agent_name:'Builder '+i,display_name:'Builder '+i,agent_type:'claude',source_type:'claude',updated_at:iso(-3600000-i*1000),created_at:iso(-7200000),last_message_at:iso(-3600000-i*1000),last_timestamp:iso(-3600000-i*1000),duration_sec:600,message_count:12,board_project:'redraw-sweep${__boardRun}',starred:true,archived:false})),total:40,page:1,page_size:50});
 if(p==='/api/saved')return J({open:40,done:0,items:many(i=>({id:i+1,kind:'board',ref:'redraw-sweep${__boardRun}',key:String(i+1),title:'Orchestrator',snippet:'Saved change '+i,team:'redraw-sweep${__boardRun}',saved_at:iso(-3600000)}))});
 if(p==='/api/board/redraw-sweep${__boardRun}/artifacts')return J({project:'redraw-sweep${__boardRun}',artifacts,total:40,all:40,limit:100,offset:0,has_more:false});
 if(p==='/api/team-artifacts')return J({artifacts:artifacts.slice(0,Number(url.searchParams.get('limit')||100)),limit:100,offset:0,has_more:false,total:40,all:40,teams:[{board_id:'redraw-sweep${__boardRun}',team:'redraw-sweep${__boardRun}',all:40}]});
 return real(u,o);
 };})();`;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=require('./helpers/scene_shots')(Page,'polled-sweep');const results=[];
 const duration=Number(process.env.SCROLL_SWEEP_MS||61000), only=process.env.SCROLL_SWEEP_ONLY, screen=process.env.SCROLL_SWEEP_SCREEN; // SCREEN: one screen by its exact name (task #27953); ONLY: scenes whose name holds any of the comma-separated words
 const open=async url=>{await Page.navigate({url:BASE+url});await Page.loadEventFired();await install();await coralReady(ev);await ev(`(()=>{window.__m.seed();T.state.liveSessions=Object.values(window.__m.agents).map(a=>window.__m.entry(a));T.render.renderLiveSessions(T.state.liveSessions);return true;})()`);};
 try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Page.addScriptToEvaluateOnNewDocument({source:FIXTURE});
 await open('/');
 await ev(`(async()=>{const post=async(p,b)=>{const r=await fetch('/api/board/${TEAM}/'+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});if(!r.ok)throw Error(p+': '+r.status);return r.json();};
 await post('subscribe',{subscriber_id:'Orchestrator',job_title:'Orchestrator'});await post('subscribe',{subscriber_id:'Operator',job_title:'Operator'});
 for(let i=0;i<40;i++){const g=await post('goals',{title:'Sweep goal '+i,outcome:'Keep the list stable',done_when:'Reviewed',state:'active',subscriber_id:'Orchestrator',created_by:'Orchestrator'});await post('tasks',{title:'Sweep task '+i,goal_id:g.id||g.goal?.id,created_by:'Orchestrator'});await post('messages',{subscriber_id:'Orchestrator',content:'@Operator please check change '+i+' before the next release.',ask:true});}
 return true;})()`);
 const queue=(name,url,setup='true')=>({screen:'Queue',name,url,setup,root:'#queue-tab-body'});
 const inbox=tab=>({screen:tab.startsWith('chats')?'Chats':'Inbox',name:'Inbox '+tab,url:tab==='chats-group'?'/inbox/boards':tab.startsWith('chats-')?'/inbox/chats/'+tab.slice(6):'/inbox/'+tab,root:'#group-table-view, #inbox-page'});
 const cases=[queue('Resources all','/queue'),queue('Resource slots','/queue?resource=computer-0'),queue('Resource spread','/queue?resource=computer-0&view=spread'),queue('Merges','/queue?view=merges'),...['held','rules','records'].map(t=>queue('Spend '+t,'/queue?spend=Daily%20budgets',`document.getElementById('queue-spend-tab-${t}')?.click();true`)),
 {screen:'Agents',name:'Agents',url:'/',root:'#live-sessions-list, #mobile-session-list',setup:`(()=>{localStorage.setItem('coral-group-team','true');localStorage.setItem('coral-phone-agents-view','agents');for(let i=0;i<40;i++)window.__m.add('Builder '+i,'A',1,{sleeping:false,session_id:'sweep-'+i,board_project:'${TEAM}'});window.switchNavTab('agents');return true;})()`},
 ...['needs','goals','artifacts','saved','activity','chats','chats-group','chats-notes','chats-starred','chats-active','chats-archived'].map(inbox),
 ...['table','chat'].map(mode=>({screen:'Board',name:'Board '+mode,url:'/board/'+TEAM,root:'#mb-messages',setup:`document.querySelector('.mb-view-btn[data-view="${mode}"]')?.click();true`})),
 ...Object.entries({goals:'Goals',needs:'Needs you',agents:'Agents',tasks:'Tasks',artifacts:'Artifacts',knowledge:'Knowledge',branches:'Branches',linked:'Linked teams'}).map(([tab,label])=>({screen:'Team',name:'Team '+label,url:'/team/'+TEAM+'/'+tab,root:'#team-panel-'+tab,setup:tab==='linked'?`window.__linkedSweep=true;(async()=>{await (await import((window.__coralStatic||'/static/')+'team_page.js')).openTeamPage('${TEAM}',{tab:'linked'});return true;})()`:'true'})),
 ...['running','failed','recent','jobs','workflows','asks'].map(tab=>({screen:'Automations',name:'Automations '+tab,url:'/automations/'+tab,root:'#group-table-view',setup:`window.openAutomationsFolder('${tab}');true`}))];
 const screens=[...new Set(cases.map(c=>c.screen))], picked=cases.filter(c=>(!screen||c.screen.toLowerCase()===screen.trim().toLowerCase())&&(!only||only.split(',').some(part=>c.name.toLowerCase().includes(part.toLowerCase()))));
 if(!picked.length)throw Error(`No scene matches SCROLL_SWEEP_SCREEN=${screen||''} SCROLL_SWEEP_ONLY=${only||''}: a run that observes nothing must not pass (task #27953). Screens: ${screens.join(', ')}`);
 console.log(`SWEEP scenes ${picked.length} (${screen?'screen '+screen:'all screens'}): ${picked.map(c=>c.name).join(', ')}`);
 for(const width of [1280,390]){await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
 for(const scene of picked){
 try{await open(scene.url);await waitFor(`!!document.querySelector(${JSON.stringify(scene.root)})`,scene.name+' root',15000);if(scene.setup)await ev(scene.setup);await waitFor(`[...document.querySelectorAll(${JSON.stringify(scene.root)})].some(e=>!e.hidden&&!!e.getClientRects().length)`,scene.name+' visible panel',15000); /* any of the root's matches: at 390 the first match is the hidden desktop list */await ev(framesJs(20));await waitFor(`performance.now()-(window.__sweepLastRead||0)>800`,scene.name+' initial reads settled',15000);
 await ev(`(()=>{const visible=e=>!!e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';const roots=[...document.querySelectorAll(${JSON.stringify(scene.root)})].filter(visible);if(!roots.length)throw Error('No visible root');const nodes=[...new Set(roots.flatMap(r=>[r,...r.querySelectorAll('*')]))];const boxes=nodes.filter(e=>visible(e)&&e.scrollHeight>e.clientHeight+2&&/auto|scroll/.test(getComputedStyle(e).overflowY));for(const root of roots)for(let p=root.parentElement;p;p=p.parentElement)if(visible(p)&&p.scrollHeight>p.clientHeight+2&&/auto|scroll/.test(getComputedStyle(p).overflowY)&&!boxes.includes(p))boxes.push(p);
 const rows=nodes.filter(e=>visible(e)&&e.matches('tr.dt-row,.ir-row,.nl-row,.mb-message,.session-group-item,.queue-spend-meter,.branches-row,.plain-table tbody tr,[data-goal-id],[data-task-id]'));
 for(const box of boxes)box.scrollTop=Math.round((box.scrollHeight-box.clientHeight)/2);
 window.__sweep={start:performance.now(),reads:{...window.__sweepReads},rows,boxes:boxes.map(e=>({e,id:e.id||e.className,top:e.scrollTop,max:e.scrollHeight-e.clientHeight,delta:0})),shifts:[]};window.__sweepObserver=new PerformanceObserver(list=>{for(const e of list.getEntries())if(!e.hadRecentInput)window.__sweep.shifts.push({value:e.value,sources:e.sources.map(s=>({node:s.node?.id||s.node?.className,from:s.previousRect.y,to:s.currentRect.y}))});});window.__sweepObserver.observe({type:'layout-shift'});return true;})()`);
 await shot(width+'-'+scene.name.replaceAll(' ','-')+'-before');
 // sleep-ok: Operator #25228 requires a 60s untouched observation of every polled screen, at each width.
 await waitFor(`(()=>{const p=window.__sweep;for(const b of p.boxes)b.delta=Math.max(b.delta,Math.abs(b.e.scrollTop-b.top));return performance.now()-p.start>=${duration};})()`,scene.name+' observation',duration+15000);
 const result=await ev(`(()=>{const p=window.__sweep;window.__sweepObserver.disconnect();return {seconds:(performance.now()-p.start)/1000,rows:p.rows.length,kept:p.rows.filter(e=>e.isConnected).length,boxes:p.boxes.map(b=>({id:b.id,top:b.top,end:b.e.scrollTop,max:b.max,maxDelta:b.delta,connected:b.e.isConnected})),shifts:p.shifts,reads:Object.fromEntries(Object.entries(window.__sweepReads).map(([k,v])=>[k,v-(p.reads[k]||0)]).filter(([,v])=>v))};})()`);
 results.push({width,name:scene.name,...result});console.log('SWEEP '+JSON.stringify(results.at(-1)));await shot(width+'-'+scene.name.replaceAll(' ','-')+'-after');
 }catch(e){const seen=await ev(`[...document.querySelectorAll(${JSON.stringify(scene.root)})].map(e=>({id:e.id,hidden:e.hidden,rects:e.getClientRects().length,display:getComputedStyle(e).display,parent:e.parentElement?.id||e.parentElement?.className,parentDisplay:e.parentElement&&getComputedStyle(e.parentElement).display}))`).catch(()=>null);results.push({width,name:scene.name,error:e.message,seen});console.log('SWEEP '+JSON.stringify(results.at(-1)));}
 }}
 const out=process.env.CORAL_SCREENSHOT_DIR;if(out){fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'sweep.json'),JSON.stringify(results,null,2));}
 if(results.some(r=>r.error))throw Error('Sweep has navigation/fixture errors; see SWEEP records');
 if(results.some(r=>r.boxes.some(b=>b.maxDelta>1||!b.connected)))throw Error('A polled screen moved its scroll position; see SWEEP records');
 }finally{await removeBoards(ev,[TEAM]).catch(()=>{});await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
