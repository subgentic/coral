// Taskless awake agents must remain in exactly one sidebar group across wait/work transitions.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();
   const root=width===390?'#mobile-session-list':'#live-sessions-list';
   await ev(`(()=>{const m=window.__m,base=m.entry.bind(m);m.entry=a=>({...base(a),...window.__states?.[a.name],board_task:null,staleness_seconds:90000});const fetch0=window.fetch;window.fetch=(u,o)=>String(u).includes('/boards/taskless-team/status')?Promise.resolve(new Response(JSON.stringify({agents:Object.keys(window.__states||{}).map(name=>({name,session_id:name+'-id',availability:name==='boardwait'?'waiting':name==='offtask'?'busy':'available',tasks:[],waiting_on:name==='boardwait'?{kind:'message',target_id:'Orchestrator'}:null}))}),{status:200,headers:{'Content-Type':'application/json'}})):fetch0(u,o);return true})()`);

   for(const working of [false,true,false]) {
    await ev(`(()=>{localStorage.setItem('coral-group-team','true');localStorage.setItem('coral-group-task','true');const m=window.__m;for(const id of Object.keys(m.agents))delete m.agents[id];
      window.__states={idle:{working:false},boardwait:{working:false},review:{working:false,waiting_for_input:true,waiting_kind:'question',waiting_summary:'Review pending'},offtask:{working:${working}}};for(const name of Object.keys(window.__states))m.add(name,'N',2,{board_project:'taskless-team',board_is_orchestrator:false,sleeping:false,archived:false});
      T.state.liveSessions=Object.values(m.agents).map(a=>m.entry(a));T.render.renderLiveSessions(T.state.liveSessions);return true;})()`);
    await ev(`import((window.__coralStatic||'/static/')+'team_availability.js').then(m=>m.refreshTeamAvailability('taskless-team',true)).then(()=>T.render.renderLiveSessions(T.state.liveSessions))`);
    if(width===390)await ev(`import((window.__coralStatic||'/static/')+'mobile.js').then(m=>m.syncMobileAgentList())`);
    await waitFor(`!!document.querySelector('${root} .desktop-team-fold')`,width+' team row');
    await ev(`(()=>{const b=document.querySelector('${root} .desktop-team-fold');if(b&&b.getAttribute('aria-expanded')!=='true')b.click();return true;})()`);
    // Both desktop (#27886) and phone (#28179) use the shared Teams view: the agent waiting on the person (review) shows once, under No task with the others: a team has no Needs you group any more (#28567; it was once under Needs you and not again under No task, task #27984).
    const heads=[['No task',4]];
    await waitFor(`document.querySelectorAll('${root} .session-group-item').length===4&&JSON.stringify([...document.querySelectorAll('${root} .status-sub')].map(e=>[e.querySelector('.status-name').textContent,Number(e.querySelector('.session-group-count')?.textContent)]))===${JSON.stringify(JSON.stringify(heads))}`,'four taskless awake agents under '+JSON.stringify(heads));
    const got=await ev(`(()=>{const root=document.querySelector('${root}');return{ids:[...root.querySelectorAll('.session-group-item')].map(e=>e.dataset.sessionId),heads:[...root.querySelectorAll('.status-sub')].map(e=>[e.querySelector('.status-name').textContent,Number(e.querySelector('.session-group-count').textContent)])}})()`);
    assert.equal(new Set(got.ids).size,4,width+' every agent appears once');
    assert.deepEqual(got.heads,heads,width+' count matches every awake row');
   }
  }
  console.log('PASS taskless idle, board wait, Operator review and off-task work appear once with a matching No task count at 1280 and 390');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
