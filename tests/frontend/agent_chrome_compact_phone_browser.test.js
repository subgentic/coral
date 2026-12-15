// #26220: generic phone chat/terminal chrome. Team identity, roster and Needs are #26217's.
const { viewModeJs } = require('./helpers/live_view_mode');
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const BASE = require('./test_base').BASE;
const SAMPLE = ['demo-repo (main)','README.md','pkg/frontend/static/phone.css','$ git status -s',' M pkg/frontend/static/phone.css','$ git diff --stat',' pkg/frontend/static/phone.css | 42 ++++++++++++++++++-----',' 1 file changed, 30 insertions(+), 12 deletions(-)','$ npm --prefix tests/frontend run test:cloud','\x1b[32m✓ phone chrome tests (14 passed)\x1b[0m','$ '].join('\r\n');
const FAKE = `(() => { const R=window.WebSocket; class Fake { constructor(url) { this.url=url; this.readyState=0; this.sent=[]; window.__phoneTerminal=this; setTimeout(()=>{this.readyState=1; this.onopen?.({});},20); } send(d){this.sent.push(d)} close(){this.readyState=3} addEventListener(){} removeEventListener(){} } const W=function(u,p){return /\\/ws\\/terminal\\//.test(String(u))?new Fake(u):new R(u,p)}; Object.assign(W,{OPEN:1,CONNECTING:0,CLOSING:2,CLOSED:3}); W.prototype=R.prototype; window.WebSocket=W; })()`;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install,select}=await connect();
 const {coralReady,settle}=require('./helpers/wait').bind(ev);
 const shot=require('./helpers/browser_shot')(Page);
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD}); await Page.addScriptToEvaluateOnNewDocument({source:FAKE});
  await Page.addScriptToEvaluateOnNewDocument({source:`(()=>{const old=fetch.bind(window);window.fetch=(u,o)=>String(u).includes('/api/system/auth-status')?Promise.resolve(Response.json({strict_local_auth:true,password_set:true})):old(u,o)})()`});
  for(const [width,height] of [[390,844],[360,780],[640,900],[1280,900]]) {
   await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile:width<640});
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await quietLaunchNotice(Page,ev,BASE+'/'); await install(); await coralReady();
   await ev(`T.state.settings.terminal_font_size=13; window.__m.add('phone-chrome','A',8,{sleeping:false,display_name:'Demo Shell'}); true`); await select('phone-chrome');
   for(const mode of ['terminal','chat']) {
    await ev(viewModeJs(mode));
    await waitFor(mode==='terminal'?`!!window.__phoneTerminal && !!document.querySelector('#xterm-container .xterm')`:`!!document.getElementById('live-history-messages')?.getClientRects().length`,'the '+mode+' workspace',15000);
    if(mode==='terminal') {
     await waitFor(`window.__phoneTerminal.readyState===1`, 'terminal connected');
     await ev(`(()=>{window.__phoneTerminal.onmessage({data:JSON.stringify({type:'terminal_size',cols:46,rows:50,initial:true,seq:1})});const b=new TextEncoder().encode(${JSON.stringify(SAMPLE)});window.__phoneTerminal.onmessage({data:b.buffer});return true})()`);
    }
    await waitFor(`document.querySelector('.terminal-header')?.dataset.phoneMode === '${mode}'`, 'phone chrome follows mode');
    await settle(150);
    await shot('agent-chrome-'+mode+'-'+width);
    const g=await ev(`(()=>{const h=document.querySelector('#live-session-view .terminal-header'),f=document.getElementById('command-pane'),vis=e=>!!e?.getClientRects().length;return {head:h.getBoundingClientRect().height,nav:vis(document.querySelector('.phone-nav')),bar:vis(document.getElementById('terminal-statusbar')),more:vis(document.getElementById('phone-agent-more-btn')),width:document.documentElement.scrollWidth,footer:f?.getBoundingClientRect().height};})()`);
    if(width<640) {
     console.log(mode,width,JSON.stringify(g));
     const quick=mode==='terminal'?['terminal-fit-width-btn','popout-panel-toggle-btn']:['popout-panel-toggle-btn'];
     assert.equal(await ev(`Array.from(document.querySelectorAll('.terminal-header-actions > *')).filter(e=>e.getClientRects().length).length`),quick.length+1,'only the quick actions for this view and More');
     assert.ok(g.footer<=52,'52px resting composer: '+JSON.stringify(g));
     assert.ok(g.head<=49,'one 48px '+mode+' header: '+JSON.stringify(g));
     assert.equal(g.nav,false,'no global nav in a drilled-in agent workspace');
     assert.equal(g.more,true,'one overflow menu beside the quick actions');
     assert.ok(g.width<=width+1,'no page overflow');
     assert.equal(g.bar,false,'terminal state belongs in the header, not a footer strip');
     assert.equal(await ev(`${JSON.stringify(quick)}.every(id=>!!document.getElementById(id)?.getClientRects().length)`),true,'the quick actions for this view remain visible');
     await ev(`document.getElementById('phone-agent-more-btn').click(); true`);
     await waitFor(`!document.getElementById('phone-agent-more-btn-menu').hidden`,'phone action menu');
     assert.equal(await ev(`document.querySelector('[data-agent-action="live-view-switch-menu"]').textContent`),mode==='terminal'?'Show chat':'Show terminal','the view action has a clear label');
     assert.equal(await ev(`!!Array.from(document.querySelectorAll('#phone-agent-more-btn-menu button')).find(b=>b.textContent==='Model and thinking')?.getClientRects().length`),true,'composer options remain reachable');
     if(mode==='terminal') assert.match(await ev(`document.querySelector('.phone-terminal-context').textContent`),/connected.*×/i,'connection state and dimensions are in More');
     await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true`);
     await waitFor(`document.getElementById('phone-agent-more-btn-menu').hidden`,'Escape closes the menu');
     const phone=require('./helpers/agent_phone_menu')(ev,waitFor);
     for(let n=0;n<2;n++){ await phone.action('details'); await waitFor(`document.getElementById('agent-phone-details').open`,'Details can reopen after dismissal'); await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true`); await waitFor(`!document.getElementById('agent-phone-details').open`,'Escape dismisses Details'); }
     if(mode==='terminal') {
      assert.equal(await ev(`!!document.querySelector('.phone-terminal-interrupt')?.getClientRects().length`),true,'Ctrl+C is directly available');
      assert.equal(await ev(`!!document.querySelector('.command-pane .attach-image-btn')?.getClientRects().length`),false,'terminal composer uses terminal keys');
      await ev(`document.getElementById('command-input').focus(); document.querySelector('.phone-terminal-interrupt').click(); true`);
      await waitFor(`window.__phoneTerminal.sent.some(s=>{try{const m=JSON.parse(s);return m.type==='terminal_input'&&m.data===String.fromCharCode(3)}catch{return false}})`, 'Ctrl+C reaches the terminal socket');
      assert.equal(await ev(`document.activeElement===document.getElementById('command-input')`),true,'Ctrl+C leaves typing focus intact');
      assert.equal(await ev(`document.querySelector('.phone-terminal-interrupt').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true}))`),false,'a touch does not dismiss the keyboard');
      assert.equal(await ev(`document.getElementById('command-input').placeholder`),'Command…','the terminal field says Command');
     }
    } else { assert.equal(g.more,false,'desktop keeps its existing header controls'); }
   }
  }
 } finally {await restoreLaunchNotice(ev);await client.close()}
 console.log('PASS compact agent chrome at 390, 360, 640 and desktop');
})().catch(e=>{console.error(e);process.exit(1)});
