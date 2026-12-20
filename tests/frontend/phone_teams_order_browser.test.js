// Task #27626 (the Operator, on their phone: 'the teams are switching order on my phone in team mode'): the phone's Teams list keeps the order it drew across feed refreshes,
// whether the feed lists the sessions in another order (up to FEW teams kept the feed's order) or newer messages arrive (above FEW the list ranked by newest message every refresh).
// Only a team that moves between Active and Asleep changes its place.
const assert = require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const BASE=require('./test_base').BASE;
const {removeBoards}=require('./helpers/board_cleanup');
const TEAMS=['ord-alpha','ord-bravo','ord-charlie','ord-delta','ord-echo','ord-foxtrot'];
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect({phoneView:'teams'});
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:`localStorage.removeItem('coral-phone-agents-view');localStorage.removeItem('coral-teams-show-all');`});await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await Emulation.setTouchEmulationEnabled({enabled:true});
  await Page.navigate({url:BASE});await Page.loadEventFired();await install();
  await ev(`import((window.__coralStatic||'/static/')+'active_teams.js').then(()=>true)`);
  // feed(n, perm, fresh, asleep): the first n teams, listed in the order perm gives, each with a last message at fresh[i] minutes ago; asleep names a team whose agents all sleep.
  await ev(`(()=>{const m=window.__m;for(const id of Object.keys(m.agents))delete m.agents[id];for(const team of ${JSON.stringify(TEAMS)})for(const [i,name] of ['Orchestrator','Dev'].entries())m.add(team+i,name,3,{board_project:team,display_name:name,board_is_orchestrator:i===0,sleeping:false});
   window.__feed=(n,perm,fresh,asleep)=>{const teams=${JSON.stringify(TEAMS)}.slice(0,n),all=Object.values(m.agents).filter(a=>teams.includes(a.board_project));const rows=perm.flatMap(p=>all.filter(a=>a.board_project===teams[p]));
    T.state.liveSessions=rows.map(a=>{const t=teams.indexOf(a.board_project);return {...m.entry(a),sleeping:a.board_project===asleep,last_message:{at:new Date(Date.now()-fresh[t]*60000).toISOString()},summary:'Work for '+a.board_project,last_activity:new Date(Date.now()-60000).toISOString()};});
    T.render.renderLiveSessions(T.state.liveSessions);return true;};return true})()`);
  const order=()=>ev(`[...document.querySelectorAll('#mobile-session-list .desktop-team-row')].map(r=>r.querySelector('[data-team]').dataset.team.split(':').pop()).join(',')`);
  const feed=async(n,perm,fresh,asleep)=>{await ev(`window.__feed(${n},${JSON.stringify(perm)},${JSON.stringify(fresh)},${JSON.stringify(asleep||'')})`);await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row').length>=${asleep?n-1:n}`,n+' team rows',5000);return order();};

  // Up to FEW (4) teams: the feed lists the sessions in another order on each refresh.
  const few=await feed(4,[0,1,2,3],[1,2,3,4]);
  for(const perm of [[3,2,1,0],[2,0,3,1],[1,3,0,2]]) assert.equal(await feed(4,perm,[1,2,3,4]),few,`4 teams: a feed in order ${perm} keeps the drawn order`);

  // Above FEW: newer messages arrive in other teams (and the feed order changes too).
  const many=await feed(6,[0,1,2,3,4,5],[1,2,3,4,5,6]);
  for(const [perm,fresh] of [[[5,4,3,2,1,0],[6,5,4,3,2,1]],[[2,5,0,3,1,4],[3,1,6,2,5,4]],[[4,0,5,1,3,2],[2,6,1,5,3,4]]]) assert.equal(await feed(6,perm,fresh),many,`6 teams: newest messages ${fresh} keep the drawn order`);

  // A team that falls asleep leaves for the Asleep row; when it wakes it is back at its place.
  const sleeper=many.split(',')[1];
  const without=await feed(6,[0,1,2,3,4,5],[1,2,3,4,5,6],sleeper);
  assert.equal(without,many.split(',').filter(k=>k!==sleeper).join(','),'an asleep team folds behind the Asleep row and the rest keep their order');
  assert.equal(await feed(6,[5,4,3,2,1,0],[6,5,4,3,2,1]),many,'the woken team is back at its place');
  console.log('phone_teams_order_browser: 4 and 6 teams keep the drawn order across 6 reordered refreshes at 390; sleep and wake keep the rest in place');
 }finally{await removeBoards(ev,TEAMS).catch(()=>{});await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
