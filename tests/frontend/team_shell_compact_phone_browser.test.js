// #26219: the approved compact team shell; fixtures only, isolated runner.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, goTab } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const { BASE } = require('./test_base');
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const { coralReady, settle } = require('./helpers/wait').bind(ev);
 const shot = require('./helpers/browser_shot')(Page);
 const team = 'mobile-audit-team';
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  await Page.addScriptToEvaluateOnNewDocument({source:`(() => { const old=window.fetch.bind(window); window.fetch=(u,o)=>String(u).includes('/api/system/auth-status') ? Promise.resolve(new Response(JSON.stringify({strict_local_auth:true,password_set:true}),{headers:{'Content-Type':'application/json'}})) : old(u,o); })()`});
  for (const [width,height] of [[390,844],[360,780],[640,900],[1280,900]]) {
   await Emulation.setDeviceMetricsOverride({ width,height,deviceScaleFactor:1,mobile:width<640 });
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await quietLaunchNotice(Page,ev,BASE+'/'); await install(); await coralReady(); await installTP(ev); await seed(ev,team);
   await ev(`window.switchNavTab('agents'); window.openTeamPage('${team}',{tab:'messages'}); true`);
   await waitFor("!!document.querySelector('#team-panel-messages .mb-board')",'the team Board',15000); await settle(300);
   const sizes=await ev(`(() => { const box=id=>document.getElementById(id)?.getBoundingClientRect().toJSON(); const visible=id=>!!document.getElementById(id)?.getClientRects().length; return {head:box('team-page-head'),nav:!!document.querySelector('.phone-nav')?.getClientRects().length,add:visible('team-page-add-agent'),search:visible('team-page-search'),chip:visible('team-page-status-chip'),body:document.documentElement.scrollWidth}; })()`);
   await shot('team-shell-compact-'+width);
   if(width<640) {
    assert.ok(sizes.head.height<=49,'single 48px team header: '+JSON.stringify(sizes));
    assert.equal(sizes.nav,false,'no global nav inside a team');
    assert.equal(sizes.add,false,'Add agent lives in More');
    assert.equal(sizes.chip,false,'attention belongs on Needs');
    assert.equal(sizes.search,true,'header search toggle');
    assert.deepEqual(await ev(`[...document.querySelectorAll('#team-tabs [role=tab]')].filter(e=>e.getClientRects().length).map(e=>e.dataset.tab)`),['goals','needs','agents','tasks'],'approved primary tabs; Artifacts remains in More');
    assert.ok(sizes.body<=width+1,'no horizontal overflow');
    assert.equal(await ev(`(() => { const f=document.querySelector('#team-panel-messages .mb-post-form'); return f.scrollWidth > f.clientWidth && !['hidden','clip'].includes(getComputedStyle(f).overflowX); })()`),false,'no native horizontal scrollbar from expanded touch areas inside the composer');
    await ev(`document.getElementById('team-page-search').click(); true`);
    assert.equal(await ev(`!!document.querySelector('#team-panel-messages .list-bar-search')?.getClientRects().length`),true,'header search reveals the Board field');
    await ev(`document.getElementById('team-page-search').click(); true`);
    for (const tab of ['Goals','Tasks','Artifacts','Agents']) {
     await goTab(ev,settle,tab);
     assert.equal(await ev(`Math.round(document.getElementById('team-page-head').getBoundingClientRect().height)`),48,tab+' shares the same single-row shell');
     assert.equal(await ev(`!!document.querySelector('.phone-nav')?.getClientRects().length`),false,tab+' has no global nav');
     await shot('team-shell-compact-'+width+'-'+tab.toLowerCase());
    }
   } else {
    assert.equal(sizes.add,width !== 640,'the baseline Add agent placement remains');
    assert.equal(sizes.search,false,'the new phone search control stays hidden at 640px and above');
    assert.equal(await ev(`document.querySelector('#team-tab-needs .team-tab-label').textContent`),width === 640 ? 'Needs' : 'Needs you','the baseline responsive tab label remains');
    if(width === 640) {
     assert.deepEqual(await ev(`[...document.querySelectorAll('#team-tabs [role=tab]')].filter(e=>e.getClientRects().length).map(e=>e.dataset.tab)`),['goals','needs','agents','tasks','artifacts'],'640px retains its original five primary tabs');
     await ev(`document.getElementById('team-tab-more').click(); true`);
     await waitFor(`!!document.querySelector('#team-tabs-more-menu')?.getClientRects().length && !document.getElementById('team-tabs-more-menu').hidden`,'the original overflow menu at 640px',10000);
     assert.deepEqual(await ev(`[...document.querySelectorAll('#team-tabs-more-menu [role=menuitem]')].filter(e=>e.getClientRects().length).map(e=>e.dataset.tab)`),['knowledge','messages','activity','branches','linked'],'640px retains the original overflow choices');
     await ev(`document.getElementById('team-tab-more').click(); true`);
    }
   }
  }
 } finally {await removeBoards(ev,[team]).catch(()=>{}); await restoreLaunchNotice(ev); await client.close();}
 console.log('PASS compact team shell at 390, 360 and desktop');
})().catch(e=>{console.error(e);process.exit(1);});
