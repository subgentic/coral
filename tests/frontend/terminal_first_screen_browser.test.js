// #26183: a 220x78 screen must survive the first phone attach without a key.
'use strict';
const { viewModeJs } = require('./helpers/live_view_mode');
const assert=require('node:assert/strict');
require('./helpers/requires_tmux')('terminal_first_screen_browser');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('./helpers/child_process');
const {connect}=require('./agent_view_harness');
const {launchStandIn}=require('./helpers/stand_in_agent');
const BASE=require('./test_base').BASE,SOCK=process.env.CORAL_TEST_TMUX_SOCKET;
assert.ok(SOCK&&!SOCK.includes('/.coral/'));
const tmux=(...args)=>execFileSync('tmux',['-S',SOCK,...args],{encoding:'utf8',env:{...process.env,TMUX:'',TMUX_PANE:''}});
const key=fs.readFileSync(path.join(process.env.CORAL_TEST_DATA_DIR,'api_key'),'utf8').trim();
const api=async(method,route,body)=>{const r=await fetch(BASE+route,{method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json()}};
(async()=>{
 const {client,Page,Emulation,ev,waitFor}=await connect();let agent;
 const shot=require('./helpers/browser_shot')(Page);
 try{
  agent=await launchStandIn(api,{displayName:'First screen TUI'});assert.ok(agent.token,agent.diag);
  tmux('resize-window','-t',`=${agent.name}:`,'-x','220','-y','78');
  const program=path.join(path.dirname((await api('GET','/api/settings')).data.settings.cli_path_claude),'screen.js');
  fs.writeFileSync(program,`process.stdout.write('\x1b[?1049h\x1b[2J');for(let r=1;r<=78;r++)process.stdout.write('\x1b['+r+';1HROW_'+String(r).padStart(2,'0')+' '+'.'.repeat(190)+' RIGHT_'+r);process.stdout.write('\x1b[40;110HCENTER_MARK');setInterval(()=>{},1000);`);
  tmux('respawn-pane','-k','-t',`=${agent.name}:0.0`,process.execPath+' '+program);
  await Page.enable();await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});await Emulation.setTouchEmulationEnabled({enabled:true});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();
  await waitFor(`typeof selectLiveSession==='function'`,'dashboard');
  await ev(`(async () => { await ${viewModeJs('terminal')};selectLiveSession(${JSON.stringify(agent.name)},'claude',${JSON.stringify(agent.sid)},'local'); return true; })()`);
  const mod=`(window.__coralStatic||'/static/')+'xterm_renderer.js'`;
  await waitFor(`import(${mod}).then(m=>m.isTerminalWsOpen()&&m.getTerminal()?.cols===220&&m.getTerminal()?.rows===78)`,'pane dimensions',15000);
  // Flush xterm's parser queue before comparing its screen with the real pane.
  await waitFor(`import(${mod}).then(async m=>{const t=m.getTerminal();await new Promise(r=>t.write('',r));return (t.buffer.active.getLine(t.buffer.active.baseY+77)?.translateToString(true)||'').includes('RIGHT_78')})`,'phone: the last row of the screen is painted',15000);
  const rows=await ev(`(async()=>{const t=(await import(${mod})).getTerminal();await new Promise(r=>t.write('',r));return Array.from({length:78},(_,i)=>t.buffer.active.getLine(t.buffer.active.baseY+i)?.translateToString(true)||'')})()`);
  await shot('terminal-first-screen-phone');
  const capture=tmux('capture-pane','-p','-t',`=${agent.name}:0.0`).split('\n').slice(0,78);
  assert.equal(capture.length,78);assert.ok(capture[39].includes('CENTER_MARK'),'fixture full screen');
  assert.deepEqual(rows,capture,'first painted screen must equal capture-pane without any key');
  await ev(`window.disconnectTerminalWs();true`);
  // A desktop viewer follows the same shared pane (e.g. Hub View mode).
  await ev(`import((window.__coralStatic||'/static/')+'state.js').then(m=>{m.state.currentSession.hubReadOnly=true;return true})`);
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await Emulation.setTouchEmulationEnabled({enabled:false});
  await ev(`window.connectTerminalWs(${JSON.stringify(agent.name)},'claude',${JSON.stringify(agent.sid)},'local');true`);
  await waitFor(`import(${mod}).then(m=>m.isTerminalWsOpen()&&m.getTerminal()?.cols===220&&m.getTerminal()?.rows===78)`,'desktop pane dimensions',15000);
  // the size is set before the pane's screen has all arrived: wait for the last row, then compare
  await waitFor(`import(${mod}).then(async m=>{const t=m.getTerminal();await new Promise(r=>t.write('',r));return (t.buffer.active.getLine(t.buffer.active.baseY+77)?.translateToString(true)||'').includes('RIGHT_78')})`,'desktop: the last row of the screen is painted',15000);
  const desktop=await ev(`(async()=>{const t=(await import(${mod})).getTerminal();await new Promise(r=>t.write('',r));return Array.from({length:78},(_,i)=>t.buffer.active.getLine(t.buffer.active.baseY+i)?.translateToString(true)||'')})()`);
  assert.deepEqual(desktop,capture,'desktop viewer first screen matches without input');
  await shot('terminal-first-screen-desktop');
  console.log('terminal_first_screen_browser: phone and desktop ok');
 }finally{await client.close();if(agent)await agent.stop();}
})().catch(e=>{console.error(e);process.exitCode=1});
