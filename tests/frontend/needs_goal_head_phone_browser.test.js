// Task #22631 (UI/UX MUSTs from task #22622, inbox mock v4 "Needs you - phone"): at 390 a goal head's strip reads
// [New] [Active] harbor-web (O) ............ 14m ago: the state pill first, the driver's avatar between the team link and the time,
// and the team link at its natural width (ellipsized only when the strip really has no room). Checked with a long and a short team name.
const assert=require('node:assert/strict');const fs=require('node:fs');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const {connect}=require('./agent_view_harness');const {coralReady}=require('./helpers/wait');
const {removeBoards}=require('./helpers/board_cleanup');const BASE=require('./test_base').BASE;
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const sfx=Date.now().toString(36).slice(-4);
const teams={long:'harbor-web-'+sfx,short:'hw'+sfx};
try{await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Page.addScriptToEvaluateOnNewDocument({source:"localStorage.removeItem('coral-inbox-group-mode');localStorage.removeItem('coral-inbox-needs-tab');"});
let goals=null;
for(const [label,width,theme] of [['390-dark',390,'dark'],['390-light',390,'light'],['1280-dark',1280,'dark']]){
 await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width<=760});await Emulation.setTouchEmulationEnabled({enabled:width<=760});
 await seedNeedsDefaults(Page); await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','settings');await ev(`document.documentElement.setAttribute('data-theme',${JSON.stringify(theme)});true`);
 if(!goals){goals={};for(const [k,team] of Object.entries(teams)){
  await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Orchestrator',job_title:'Orchestrator'})}).then(r=>r.status)`);
  goals[k]=await ev(`fetch('/api/board/${team}/goals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Operator',title:${JSON.stringify(k==='long'?'Checkout flow refresh':'Short team goal')},outcome:'o',done_when:'d',state:'active',driver:'Orchestrator'})}).then(r=>r.json()).then(g=>g.id)`);
  assert.ok(Number(goals[k])>0,'goal created on '+team);}
}
 const rows={};let n=0;for(const [k,team] of Object.entries(teams))rows[team]=[0,1].map(i=>{n++;return {id:n.toString(16).padStart(64,'0'),name:'File '+n+'.md',uri:'coral://artifacts/'+n.toString(16).padStart(64,'0'),produced_by:'Orchestrator',session_id:'s-'+n,created_at:new Date(Date.now()-n*60000).toISOString(),media_type:'text/markdown',available:true,tags:k==='long'?['for review']:['for review','read'],goal_id:goals[k],goal_title:k==='long'?'Checkout flow refresh':'Short team goal',series_id:'series-'+n,version:1};});
 await ev(`(()=>{const original=window.fetch.bind(window),json=b=>Promise.resolve(Response.json(b)),rows=${JSON.stringify(rows)};window.fetch=(url,opts={})=>{const u=new URL(String(url),location.href);if(u.pathname==='/api/team-artifacts')return json(window.__reviewFixturePage(u,location.href,rows));for(const t of Object.keys(rows))if(u.pathname==='/api/board/'+t+'/artifacts')return json({artifacts:rows[t],has_more:false});return original(url,opts);};return true;})()`);
 await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
 await waitFor(`[...document.querySelectorAll('.nl-group-head.nl-goal')].filter(h=>[...h.querySelectorAll('.ir-status .chip')].some(c=>c.textContent==='Active')).length>=2`,'both goal heads drew their state from the goals read');
 const heads=await ev(`[...document.querySelectorAll('.nl-group-head.nl-goal')].map(h=>{const side=h.querySelector(':scope > .ir-side'),vis=[...side.children].filter(c=>c.getClientRects().length&&c.getBoundingClientRect().width>0&&!c.matches('.ir-fold,.ir-actions,.ir-star:empty')),box=c=>c?c.getBoundingClientRect():null,team=side.querySelector('.ir-team'),link=team&&team.querySelector('.team-label-link,button,a'),agent=side.querySelector('.ir-agent'),time=side.querySelector('.ir-time'),status=side.querySelector('.ir-status');
  return {title:h.querySelector('.ir-name')?.textContent,first:vis.sort((a,b)=>box(a).left-box(b).left).map(c=>c.className.split(' ')[0]),chips:[...status.querySelectorAll('.chip')].map(c=>c.textContent),aria:h.getAttribute('aria-label'),statusL:box(status)?.left,teamL:box(team)?.left,teamR:box(team)?.right,agentL:box(agent)?.left,agentR:box(agent)?.right,agentW:box(agent)?.width,timeL:box(time)?.left,linkText:link?.textContent,linkW:link?link.getBoundingClientRect().width:0,linkSW:link?(()=>{const r=document.createRange();r.selectNodeContents(link);return r.getBoundingClientRect().width;})():0,titleW:box(h.querySelector('.ir-name'))?.width};})`);
 for(const h of heads){
  if(width<=760){
   const unread=/Checkout flow/.test(h.title);
   assert.deepEqual(h.chips,unread?['New','Active']:['Active'],label+': unread goal adds New while preserving its Active state; read goal keeps Active');
   assert.equal(h.aria.startsWith('Unread.'),unread,label+': accessible attention agrees with the New chip');
   assert.equal(h.first[0],'ir-status',label+': the state pill comes first in the strip: '+JSON.stringify(h.first));
   assert.ok(h.statusL<h.teamL&&h.teamR<=h.agentL+1&&h.agentW>0&&h.agentR<=h.timeL+1,label+': pill, team, avatar, time in that order: '+JSON.stringify(h));
   assert.ok(h.linkSW<=h.linkW+0.5,label+': the team link '+h.linkText+' shows whole ('+h.linkW+' of '+h.linkSW+'px of text; a tap-target ::after is not the text)');
  }else assert.ok(h.titleW>80,label+': the goal title keeps its room at 1280');
 }
 if(width<=760)assert.ok(heads.find(h=>/harbor-web/.test(h.linkText)).linkW>72,label+': a long team name is not cut to the old 65-72px cap');
 assert.equal(await ev(`document.documentElement.scrollWidth>innerWidth+1`),false,'no horizontal overflow at '+label);
 if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/needs-goal-head-'+label+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
}
console.log('PASS needs goal head phone: New and Active chips share the first strip slot, avatar between team and time, team link at natural width (long and short names)');
}finally{await removeBoards(ev,Object.values(teams)).catch(()=>{});await client.close();}})().catch(e=>{console.error(e);process.exit(1);});
