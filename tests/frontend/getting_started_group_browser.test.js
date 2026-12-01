// #23424: the existing welcome steps get one Inbox-only group, with saved progress and no data migration.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {connect}=require('./agent_view_harness');const {coralReady}=require('./helpers/wait');const BASE=require('./test_base').BASE;
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
try{await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
for(const width of [1280,390])for(const theme of ['light','dark']){
 await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','settings');
 await ev(`(()=>{document.documentElement.dataset.theme='${theme}';const real=window.fetch.bind(window),json=x=>Promise.resolve(Response.json(x));window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;if(p==='/api/board/projects')return json([]);if(p==='/api/settings'&&o.method==='PUT')return json({});if(p==='/api/operator-asks')return json([{board:'getting-started-test',kind:'ask',id:1,asker:'Dev',text:'Keep the real goal',goal_id:1,goal_title:'Build the app',at:new Date().toISOString()},{board:'getting-started-test',kind:'ask',id:2,asker:'Dev',text:'A question with no goal',at:new Date().toISOString()}]);return real(u,o);};T.state.liveSessions=[];T.state.settings={...T.state.settings,inbox_welcome:'on',inbox_welcome_done:'',inbox_welcome_setup:'off'};localStorage.setItem('coral-inbox-group-mode','goal');return true})()`);
 await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
 await waitFor(`!!document.querySelector('.nl-getting-started')`,'dedicated Getting started group');
 const h=`document.querySelector('.nl-getting-started')`,body=`document.getElementById(${h}.querySelector('[data-ir-ctl=fold]').getAttribute('aria-controls'))`;
 assert.match(await ev(`${h}.textContent`),/Getting started.*5 steps.*From Coral/);
 assert.equal(await ev(`${body}.querySelectorAll('.nl-row').length`),5);
 assert.equal(await ev(`${body}.hidden`),false,'starts open');
 assert.equal(await ev(`!!${h}.querySelector('.ir-id,.ir-team:not(:empty),.ir-status:not(:empty)')||${h}.textContent.includes('Open goal')`),false,'not a real goal');
 assert.equal(await ev(`[...document.querySelectorAll('.nl-group-head')].at(-1)===${h}`),true,'sorted after goals and untied items');
 await ev(`${h}.querySelector('.ir-name').click();true`);assert.equal(await ev(`${body}.hidden`),true,'title folds');
 await ev(`document.dispatchEvent(new CustomEvent('coral:welcome-changed'));true`);await waitFor(`${body}.hidden`,'fold survives redraw');
 await ev(`${h}.querySelector('[data-ir-ctl=fold]').click();true`);
 const snap=async phase=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/getting-started-${phase}-${width}-${theme}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 await snap('new');
 await ev(`T.state.settings.inbox_welcome_done='guide,agent,team';import((window.__coralStatic||'/static/')+'welcome_items.js').then(m=>{m.syncWelcome();document.dispatchEvent(new CustomEvent('coral:welcome-changed'));return true})`);
 await waitFor(`${h}.textContent.includes('2 left')&&${h}.textContent.includes('3 of 5 done')`,'saved upgrade progress');
 assert.equal(await ev(`${body}.querySelectorAll('.nl-row').length`),2,'done steps stay gone');await snap('partial');
 await ev(`document.querySelector('.nl-visible-group > button').click();true`);await waitFor(`!document.getElementById('needs-group-by-menu').hidden`,'group menu');
 await ev(`[...document.querySelectorAll('#needs-group-by-menu button')].find(b=>b.textContent==='None').click();true`);
 await waitFor(`!document.querySelector('.nl-getting-started')&&document.querySelectorAll('.nl-row[data-needs-key*="welcome:"]').length===2`,'flat rows');
 assert.equal(await ev(`[...document.querySelectorAll('.nl-row[data-needs-key*="welcome:"]')].every(r=>r.querySelector('.ir-context').textContent.includes('Getting started'))`),true,'flat rows name their group');await snap('flat');
 await ev(`T.state.settings.inbox_welcome_done='guide,agent,team,asks';import((window.__coralStatic||'/static/')+'welcome_items.js').then(m=>{m.syncWelcome();document.dispatchEvent(new CustomEvent('coral:welcome-changed'));return true})`);
 await waitFor(`document.querySelectorAll('.nl-row[data-needs-key*="welcome:"]').length===1`,'last step');
 await ev(`document.querySelector('.nl-row[data-needs-key*="welcome:"] .inbox-main-action').click();true`);
 await waitFor(`!document.querySelector('.nl-row[data-needs-key*="welcome:"]')&&[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes('Getting started is done.'))`,'last step disappears with completion message');
 assert.equal(await ev(`[...document.querySelectorAll('.toast')].filter(t=>t.textContent.includes('Getting started is done.')).length`),1,'one completion notice');
 assert.equal(await ev(`T.state.settings.inbox_welcome`),'off');
 assert.equal(await ev(`document.documentElement.scrollWidth>innerWidth`),false,'no overflow');
}
console.log('PASS Getting started grouping, progress, fold, flat labels and completion in four layouts');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exitCode=1});
