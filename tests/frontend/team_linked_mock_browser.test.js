// R2-MUST-12..15: Linked teams and the real team shell against mock v4. Hub navigation is recorded, never opened.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {install:installTP,seed}=require('./helpers/team_page');
const {removeBoards}=require('./helpers/board_cleanup');
const {coralReady,framesJs}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
const tail=Date.now().toString(32).replace(/[0189]/g,'a').slice(-10).padStart(10,'a');
const TEAM='b-'+tail,PEER='b-'+tail.slice(0,9)+(tail.endsWith('a')?'b':'a'),SELF='mock-local-server';
const LINKS={linkable:true,links:[{server_id:SELF,team_id:PEER,team_label:'lantern-app',server_label:'This computer'},{server_id:'billing-host',team_id:'b-dddddddddd',team_label:'billing-hub',server_label:'workstation-east'}],links_out:[{server_id:SELF,team_id:PEER,team_label:'lantern-app',server_label:'This computer'},{server_id:'build-host',team_id:'b-eeeeeeeeee',team_label:'meadow-ops',server_label:'build-runner-02'}]};
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect(),failures=[],shot=require('./helpers/scene_shots')(Page);
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390])for(const theme of ['light','dark']){
   const phone=width===390;await Emulation.setDeviceMetricsOverride({width,height:phone?844:800,deviceScaleFactor:1,mobile:phone});await Emulation.setTouchEmulationEnabled({enabled:phone});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','settings');await installTP(ev);await seed(ev,TEAM);
   await ev(`(async()=>{const real=window.fetch;window.__hubOpens=[];window.open=(...a)=>{window.__hubOpens.push(a);return null;};window.__linkedFixture=${JSON.stringify(LINKS)};window.fetch=(u,o)=>{const p=new URL(String(u),location.origin).pathname;const j=b=>Promise.resolve(Response.json(b));if(p==='/api/cloud/status')return j({state:'connected',hub_url:'https://hub.example.test/ignored?team=x',server_id:'${SELF}'});if(p==='/api/board/${TEAM}/cross-team-state')return j(window.__linkedFixture);return real(u,o);};await fetch('/api/board/${PEER}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Operator'})});const m=await import((window.__coralStatic||'/static/')+'server_base.js');m.noteBoardLabel('local','${TEAM}','harbor-web');m.noteBoardLabel('local','${PEER}','lantern-app');document.documentElement.dataset.theme='${theme}';return true;})()`);
   await ev(`window.openTeamPage('${TEAM}',{tab:'linked'});true`);
   await waitFor(`document.querySelectorAll('#team-page-links .ir-row').length===3`,'three linked peer rows',10000);await ev(framesJs(3));
   const summary=await ev(`document.querySelector('.team-links-summary')?.innerText||''`);assert.match(summary,/3 linked teams/,'summary replaces repeated heading');assert.equal(summary.includes('cross-team'),!phone,'responsive summary copy');
   assert.ok(await ev(`!!document.querySelector('.team-links-head a.btn-primary[href="https://hub.example.test/team-links"][target="_blank"]')`),'Hub action is the linked safe origin, in a new tab');
   const tabs=await ev(`(()=>{const r=document.getElementById('team-tabs-row').getBoundingClientRect(),v=[...document.querySelectorAll('#team-tabs [role=tab]')].filter(t=>t.getClientRects().length),m=document.getElementById('team-tab-more');return {height:r.height,tops:v.map(t=>Math.round(t.getBoundingClientRect().top)),keys:v.map(t=>t.dataset.tab),more:getComputedStyle(m).display,word:m.querySelector('.team-tab-label').textContent,over:document.documentElement.scrollWidth>innerWidth+1,linked:(()=>{const n=document.getElementById('team-tab-linked'),b=n.getBoundingClientRect();return {shown:!!n.getClientRects().length,cut:n.scrollWidth>n.clientWidth+1,right:b.right};})()};})()`);
   assert.equal(tabs.over,false,'no page overflow');assert.equal(new Set(tabs.tops).size,1,'tabs occupy one row');
   if(phone){assert.deepEqual(tabs.keys,['goals','needs','agents','tasks','artifacts']);assert.notEqual(tabs.more,'none');assert.equal(tabs.word,'Linked');assert.ok(tabs.height<=51,'compact phone row');}else assert.ok(tabs.linked.shown&&!tabs.linked.cut&&tabs.linked.right<=1280,'desktop Linked teams is whole');
   const rows=await ev(`[...document.querySelectorAll('#team-page-links .ir-row')].map(r=>({title:r.querySelector('.ir-name').textContent,status:r.querySelector('.chip')?.textContent,classes:r.querySelector('.chip')?.className,scope:r.querySelector('.ir-time')?.textContent,spoken:r.getAttribute('aria-label')}))`);
   assert.deepEqual(rows.map(r=>r.title),['lantern-app','meadow-ops','billing-hub']);for(const [i,tone]of ['green','purple','blue'].entries())assert.ok(rows[i].classes.includes('ir-tone-'+tone),'direction tone '+tone);
   if(JSON.stringify(rows.map(r=>r.scope))!==JSON.stringify(['Local','Hub linked','Hub linked']))failures.push(width+' '+theme+': scope labels missing');if(!rows[0].spoken.includes('This computer')||!rows[0].spoken.includes('Local'))failures.push(width+' '+theme+': badge/scope missing from row name');
   await shot('linked-current-'+width+'-'+theme);if(!phone){const b=await ev(`(()=>{const r=document.querySelector('#team-page-links .ir-row').getBoundingClientRect();return {x:r.left+70,y:r.top+r.height/2};})()`);await client.Input.dispatchMouseEvent({type:'mouseMoved',...b});await ev(framesJs(3));await shot('linked-hover-'+width+'-'+theme);}
   if(phone){await ev(`document.querySelector('#team-page-links .ir-more').click();true`);await waitFor(`!!document.querySelector('#team-page-links [role=menu]:not([hidden])')`,'phone peer menu');assert.ok(await ev(`[...document.querySelectorAll('#team-page-links [role=menuitem]')].some(b=>/Open team/.test(b.textContent))&&[...document.querySelectorAll('#team-page-links [role=menuitem]')].some(b=>/Hub/.test(b.textContent))`),'local phone menu carries both actions');await ev(`import((window.__coralStatic||'/static/')+'menu_button.js').then(m=>m.closeMenus()).then(()=>true)`);}
   const peerOpen=phone?`[...document.querySelectorAll('#team-page-links [role=menuitem]')].find(b=>b.textContent.trim()==='Open team')`:`[...document.querySelectorAll('#team-page-links .ir-row:first-child [data-ir-ctl^="act:"]')].find(b=>b.textContent.trim()==='Open team')`;
   if(phone){await ev(`document.querySelector('#team-page-links .ir-more').click();true`);await waitFor(`!!document.querySelector('#team-page-links [role=menu]:not([hidden])')`,'phone local menu reopened');}
   await ev(`${peerOpen}.click();true`);await waitFor(`location.pathname.includes('/team/${PEER}/goals')`,'local Open team route',10000);
  }
 }finally{await removeBoards(ev,[TEAM,PEER]).catch(()=>{});await client.close();}
 assert.deepEqual(failures,[],'all mock badge/scope requirements');console.log('team_linked_mock_browser: ok');
})().catch(e=>{console.error(e);process.exit(1);});
