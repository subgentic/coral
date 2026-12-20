// #28200 / #28179: phone Home is Teams and Projects even with an old Agents
// preference. The removed mode controls must not return in any theme or under
// forced colours. The retained creation control remains keyboard reachable.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {setTheme} = require('./helpers/contrast');
const {coralReady, framesJs} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install} = await connect();
 const shot = require('./helpers/browser_shot')(Page);
 try {
  await Page.enable();
  await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.addScriptToEvaluateOnNewDocument({source:require('./helpers/phone_agents_mode').SOURCE});
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await Emulation.setTouchEmulationEnabled({enabled:true});
  for (const saved of ['agents','teams']) {
   await Page.navigate({url:BASE});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`localStorage.setItem('coral-phone-agents-view',${JSON.stringify(saved)}); window.__m.add('Lead', 'L', 2, { sleeping:false, board_project:'choice-team', board_is_orchestrator:true }); window.__m.add('Solo', 'S', 2, { sleeping:false }); T.state.liveSessions=Object.values(window.__m.agents).map(a=>window.__m.entry(a)); T.render.renderLiveSessions(T.state.liveSessions); window.__coral._goHome(); true`);
   await waitFor(`document.querySelector('#mobile-session-list.desktop-teams-list') && window.__phoneCreate()?.getClientRects().length`, 'shared phone home');
   for (const theme of ['dark','light']) {
    await setTheme(ev,theme);await ev(framesJs(3));
    assert.equal(await ev(`document.querySelectorAll('.phone-teams-toggle button, [data-on-click="phone-teams-mode"]').length`),0,`${saved}/${theme}: both mode controls are absent`);
    assert.equal(await ev(`document.querySelector('#mobile-agent-list').dataset.phoneTeams`),'teams');
    await shot(`view-choice-${saved}-${theme}-390`);
   }
   await Emulation.setEmulatedMedia({features:[{name:'forced-colors',value:'active'}]});
   await ev(framesJs(3));
   assert.equal(await ev(`document.querySelectorAll('.phone-teams-toggle button, [data-on-click="phone-teams-mode"]').length`),0,`${saved}: forced colours cannot restore a mode switch`);
   const focus = await ev(`(() => { const b=window.__phoneCreate(); b.focus({focusVisible:true}); const r=b.getBoundingClientRect(),s=getComputedStyle(b); return {on:document.activeElement===b,visible:b.matches(':focus-visible'),w:r.width,h:r.height,outline:s.outlineStyle}; })()`);
   assert.ok(focus.on&&focus.visible&&focus.w>=44&&focus.h>=44&&focus.outline!=='none',JSON.stringify(focus));
   await shot(`view-choice-forced-focus-${saved}-390`);
   await Emulation.setEmulatedMedia({features:[]});
  }
  console.log('PASS phone Teams-only ignores both old preferences, dark/light/forced colours, with visible keyboard focus');
 } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
