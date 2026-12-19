// #28002: opening a pinned agent selects its chat without unfolding its team.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 try {
  await Page.enable();
  await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-phone-agents-view','teams');` });
  for (const width of [1280, 390]) for (const method of ['pointer', 'keyboard']) {
   await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
   await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
   const sid = await ev(`(async()=>{window.__m.agents={};for(const [name,lead] of [['Orchestrator',true],['Pinned worker',false],['Other worker',false]])window.__m.add(name,name[0],3,{board_project:'pin-chat-team',display_name:name,board_is_orchestrator:lead,sleeping:false});T.state.liveSessions=Object.values(window.__m.agents).map(a=>window.__m.entry(a));const s=T.state.liveSessions.find(s=>s.name==='Pinned worker');T.state.settings.pinned_agents=JSON.stringify([{team:'pin-chat-team',id:s.session_id}]);await import((window.__coralStatic||'/static/')+'pins.js');T.render.renderLiveSessions(T.state.liveSessions);return s.session_id})()`);
   const root = width === 1280 ? '#live-sessions-list' : '#mobile-agent-list .phone-teams-list';
   const pin = `${root} .team-pin-row`;
   await waitFor(`!!document.querySelector('${pin}')?.getClientRects().length`, `${width}: pinned row visible`);
   if (method === 'pointer') {
    const p = await ev(`(()=>{const r=document.querySelector('${pin}').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
    await client.Input.dispatchMouseEvent({type:'mousePressed',...p,button:'left',clickCount:1});
    await client.Input.dispatchMouseEvent({type:'mouseReleased',...p,button:'left',clickCount:1});
   } else {
    await ev(`document.querySelector('${pin}').focus();true`);
    await client.Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
    await client.Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   }
   await waitFor(`T.state.currentSession?.session_id===${JSON.stringify(sid)}&&document.querySelector('#terminal-header-identity')?.textContent.includes('Pinned worker')`, `${width}/${method}: pinned agent chat opens`);
   assert.equal(await ev(`!!T.state.selectedTeam`), false, 'agent chat, not the team page');
   assert.equal(await ev(`!!document.querySelector('${root} ${width===1280?'.desktop-team-agents':'.phone-team-agents'}')`), false, `${width}/${method}: no team stack or other agents opens`);
   assert.equal(await ev(`document.querySelector('${root} ${width===1280?'.desktop-team-fold':'.phone-team-row'}')?.getAttribute('aria-expanded')`), 'false', 'team stays folded');
   console.log(`PASS ${width}/${method}: only pinned agent chat`);
  }
 } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
