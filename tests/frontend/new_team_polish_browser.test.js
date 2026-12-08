// #25089: the Coral parent follows a team name; detected program paths are opt-in details.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { swapTheme } = require('./helpers/theme');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const shot = require('./helpers/scene_shots')(Page, 'new-team-polish');
 const failures = [], check = (ok, message) => { if (!ok) failures.push(message); };
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  for (const width of [1280, 390]) {
   await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
   await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
   await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
   await swapTheme(ev, 'dark');
   await ev(`(() => { const real = window.fetch; const json = x => Promise.resolve(new Response(JSON.stringify(x), {headers:{'Content-Type':'application/json'}}));
    window.fetch = (u,o={}) => { const p = new URL(String(u),location.href);
     if(p.pathname==='/api/system/cli-check') return json(p.searchParams.get('type')==='claude' ? {found:true,supported:true,signed_in:true,path:'/fixture/agent-programs/claude'} : {found:false,supported:false});
     if(p.pathname==='/api/launch-disclosure') return json({id:'polish',text:'Agents work in their team folder.',seen:true});
     if(p.pathname==='/api/board/projects') return json([]);
     return real(u,o);
    };
    T.state.settings={...T.state.settings,default_working_dir:'',inbox_first_team:'on'};T.state.liveSessions=[];T.state.servers=[];
    for(const k of Object.keys(localStorage)) if(/recent/i.test(k)) localStorage.removeItem(k);
    return true;
   })()`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>{m.updateInboxTab();return m.selectInboxTab('needs');}).then(()=>true)`);
   await waitFor(`!!document.querySelector('.first-team-content [data-state=ready]')`, 'detected provider');
   await ev(framesJs(2)); await shot('launch-' + width);
   const card = await ev(`(()=>{const c=document.querySelector('.first-team-content'),d=c.querySelector('details');return {text:c.innerText,paths:c.querySelector('.first-team-paths')?.textContent,open:d?.open,summary:d?.querySelector('summary')?.textContent,overflow:document.documentElement.scrollWidth>innerWidth+1};})()`);
   check(card.text.includes('Claude Code found'), width + ': agent name is visible');
   check(!card.text.includes('/fixture/agent-programs/claude'), width + ': raw path is hidden initially');
   check(card.open === false && card.summary === 'Agent program details', width + ': program details are collapsed and named');
   check(card.paths === 'Claude Code: /fixture/agent-programs/claude', width + ': exact detected path is retained');
   check(!card.overflow, width + ': Launch card fits the viewport');
   if (card.open === false) {
    await ev(`document.querySelector('.first-team-content details summary').focus();true`);
    if (width === 390) {
     const point=await ev(`(()=>{const r=document.querySelector('.first-team-content details summary').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
     await client.Input.dispatchTouchEvent({type:'touchStart',touchPoints:[point]});
     await client.Input.dispatchTouchEvent({type:'touchEnd',touchPoints:[]});
    } else {
     await client.Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
     await client.Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    }
    check(await ev(`document.querySelector('.first-team-content details').open && document.querySelector('.first-team-content').innerText.includes('/fixture/agent-programs/claude')`), width + ': keyboard or phone tap opens the exact program path');
    await shot('launch-details-' + width);
   }
   await ev(`(async()=>{await window.showLaunchModal();window._selectLaunchType('team');return true;})()`);
   await waitFor(`!!document.getElementById('team-where-path') && document.getElementById('team-where-path').getClientRects().length>0`, 'name and folder step');
   await ev(framesJs(2)); await shot('name-' + width);
   const empty = await ev(`({name:document.getElementById('team-board-name').value,dir:document.getElementById('launch-team-dir').value,path:document.getElementById('team-where-path').textContent})`);
   check(empty.name === '' && /[\\/]Coral$/.test(empty.dir) && !empty.path.includes('demo-team'), width + ': unnamed team defaults to the Coral parent folder');
   await ev(`(()=>{const n=document.getElementById('team-board-name');n.value='todo-crew';n.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
   await waitFor(`/todo-crew$/.test(document.getElementById('launch-team-dir').value)`, 'folder follows typed name');
   await ev(framesJs(2));
   check(await ev(`document.getElementById('team-where-path').textContent.endsWith('Coral/todo-crew') || document.getElementById('team-where-path').textContent.endsWith('Coral'+String.fromCharCode(92)+'todo-crew')`), width + ': visible folder follows name before Next');
   await shot('named-' + width);
   await ev(`import((window.__coralStatic||'/static/')+'team_steps.js').then(m=>{m.showTeamStep('start');return true;})`);
   await waitFor(`!!document.querySelector('#team-start-host .settings-group-pick select') && /todo-crew/.test(document.getElementById('team-recap').textContent)`, 'Launch options and its summary');
   await ev(framesJs(2)); await shot('options-' + width);
   const options=await ev(`({label:document.querySelector('#team-start-host .settings-group-pick-label').textContent,options:[...document.querySelector('#team-start-host .settings-group-pick select').options].map(o=>o.textContent.trim()),recap:document.getElementById('team-recap').textContent,root:document.getElementById('launch-team-dir').dataset.coralRoot})`);
   check(options.label==='Team options' && JSON.stringify(options.options)===JSON.stringify(['First task','How agents work','Check on agents','Share with other teams','Reusable instructions','Workers']), width + ': Launch options use plain section names');
   check(options.root.includes(String.fromCharCode(92)) || (options.recap.includes('~/Coral/todo-crew') && !options.recap.includes(options.root)), width + ': summary uses the same tilde folder as step 1');
   for (const section of ['workflow','health','messaging','skills','workers','start']) { // workers: the approved mock v2's last section (task #25214)
    await ev(`(()=>{const p=document.querySelector('#team-start-host .settings-group-pick select');p.value=${JSON.stringify(section)};p.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
    check(await ev(`!document.querySelector('#team-start-host .settings-pane[data-section="${section}"]').hidden`), width + ': plain section picker opens ' + section);
   }

   await ev(`import((window.__coralStatic||'/static/')+'team_steps.js').then(m=>{m.showTeamStep('team');return true;})`);

   await ev(`(()=>{const n=document.getElementById('team-board-name');n.value='';n.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
   await ev(framesJs(2));
   check(await ev(`/[\\\\/]Coral$/.test(document.getElementById('launch-team-dir').value) && !document.getElementById('team-where-path').textContent.includes('todo-crew')`), width + ': clearing name returns to the Coral parent folder');
   await ev(`import((window.__coralStatic||'/static/')+'team_folder_choice.js').then(m=>{m.useExistingFolder(document.getElementById('launch-team-dir').value);const n=document.getElementById('team-board-name');n.value='base-picked';n.dispatchEvent(new Event('input',{bubbles:true}));return true;})`);
   check(await ev(`document.getElementById('launch-team-dir').value.endsWith('base-picked')`), width + ': typing at a selected Coral base adds the team folder');
   await ev(`import((window.__coralStatic||'/static/')+'team_folder_choice.js').then(m=>{m.useExistingFolder('/work/project');const n=document.getElementById('team-board-name');n.value='renamed';n.dispatchEvent(new Event('input',{bubbles:true}));return true;})`);
   check(await ev(`document.getElementById('launch-team-dir').value==='/work/project'`), width + ': chosen folder survives a name edit');
   await ev(`import((window.__coralStatic||'/static/')+'team_folder_choice.js').then(m=>{const n=document.getElementById('team-board-name');n.value='';m.useNewFolder();return import((window.__coralStatic||'/static/')+'team_wizard.js');}).then(()=>{window.testTeamWizard();window.testTeamWizard();return true;})`);
   check(await ev(`document.getElementById('launch-team-dir').value.endsWith('sample-team')`), width + ': sample name also adds a folder below the Coral base');
   await ev(`window.hideLaunchModal();true`);
  }
  assert.deepEqual(failures, []);
  console.log('PASS new team name and Launch program details at 1280 and 390');
 } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
