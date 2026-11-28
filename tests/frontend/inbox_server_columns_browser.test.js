// #8708: every Inbox folder carries origin, sorting and a Server filter in hub mode.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {setTheme}=require('./helpers/contrast');
const BASE=require('./test_base').BASE;
const fs=require('node:fs'),path=require('node:path');
const { coralReady } = require('./helpers/wait');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const folders=['goals','tasks','chats-group','needs','saved','chats','artifacts'];
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const failures=[];
 const open=async folder=>{
  await ev(`window.switchNavTab('hub-inbox');true`);
  await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('${folder}')).then(()=>true)`);
 };
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await showTasksTab(Page); // the kept Tasks page is shown for this suite (#22109)
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();
   await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
   await ev(`(async()=>{
    const {state}=await import((window.__coralStatic||'/static/')+'state.js');window.__serverState=state;
    state.hub=true;state.servers=[{id:'local',label:'Hub',status:'online'},{id:'box-2',label:'Remote box',name:'Remote box',status:'online'}];
    for(const key of Object.keys(localStorage))if(key.includes('inbox')||key.includes('saved-filter'))localStorage.removeItem(key);
    window.__m.add('Local agent','A',1,{sleeping:false,board_project:'same-team',session_id:'local-agent'});
    window.__m.add('Remote agent','B',1,{sleeping:false,board_project:'same-team',session_id:'remote-agent',server:'box-2'});
    state.liveSessions=state.liveSessions.map(s=>({...s,waiting_for_input:true,waiting_kind:'question',waiting_since:new Date().toISOString()}));
    const real=window.fetch;window.__serverReads=[];
    window.fetch=(url,opts={})=>{
     const u=new URL(String(url),location.origin),remote=u.pathname.startsWith('/api/remote/box-2/'),p=remote?u.pathname.slice('/api/remote/box-2'.length):u.pathname;
     window.__serverReads.push(u.pathname);const label=remote?'Remote':'Local',now=new Date().toISOString();
     const json=body=>Promise.resolve(new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}}));
     if(p==='/api/goals')return json({goals:[{id:1,board_id:'same-team',title:label+' goal',state:'active',rollup:{queued:1}}]});
     if(p==='/api/board/tasks')return json({tasks:[{id:1,board_id:'same-team',board_label:label+' team',title:label+' task',status:'pending',priority:'medium',assigned_to:'Operator'}]});
     if(p==='/api/saved')return json({items:[{id:1,kind:'board',ref:'same-team',key:'1',title:label+' saved message',snippet:label+' bookmark',saved_at:now,team:'same-team'}],open:1,done:0});
     if(p==='/api/sessions/history/counts')return json({all:1,group:1,starred:0,archived:0,notes:0,active:0,tags:[],by_agent_type:{claude:1}});
     if(p==='/api/sessions/history'){
      const group=u.searchParams.get('type')==='group';
      return json({sessions:[{session_id:group?'board:same-team':'same-chat',type:group?'group':'agent',title:label+(group?' board':' chat'),display_name:label+' agent',agent_type:'claude',summary:label+' conversation',last_timestamp:now,duration_sec:60}],total:1});
     }
     if(p==='/api/sessions/history/same-chat')return json({messages:[],start:0,total:0,agent_type:'claude'});
     if(p.startsWith('/api/sessions/history/same-chat/'))return json({});
     if(p==='/api/team-artifacts'){
      const id=(remote?'b':'a').repeat(64);return json({artifacts:[{id,name:label+' report.txt',media_type:'text/plain',size:25,created_at:now,board_id:'same-team',team:label+' team',task_id:0,source:'upload',available:true,uri:'coral://artifacts/'+id,produced_by:label+' agent'}],all:1,total:1,has_more:false,teams:[{board_id:'same-team',team:label+' team',all:1}]});
     }
     if(remote)return json({});return real(url,opts);
    };(await import((window.__coralStatic||'/static/')+'inbox_tab.js')).updateInboxTab();return true;
   })()`);
   for(const folder of folders){try{
    await open(folder);
    if(folder==='goals'){ // #21846: the source-qualified team label replaces the old Server/Team columns.
     await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-card').length===2`,'two source-qualified goal sets');
     const labels=await ev(`[...document.querySelectorAll('#group-table-view .goal-decision-team')].map(e=>e.textContent)`);
     assert.ok(labels.some(t=>t.includes('This computer'))&&labels.some(t=>t.includes('Remote box')),'goal set labels identify both origins: '+JSON.stringify(labels));
     assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),'goal source labels fit both widths');
     await ev(`document.querySelector('#group-table-view .list-bar-toggle').click();true`);
     await waitFor(`document.getElementById('inbox-goals-team')?.getClientRects().length>0`,'goal Team filter');
     const choices=await ev(`[...document.getElementById('inbox-goals-team').options].map(o=>({value:o.value,text:o.textContent}))`);
     assert.ok(choices.some(o=>o.value==='@box-2/same-team'&&o.text.includes('Remote box')),'team picker names the remote source explicitly');
     await ev(`(()=>{const s=document.getElementById('inbox-goals-team');s.value='@box-2/same-team';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
     await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-card').length===1&&document.querySelector('#group-table-view .goal-decision-team').textContent.includes('Remote box')`,'source-qualified goal filter excludes the local identity');
     await ev(`(()=>{const s=document.getElementById('inbox-goals-team');s.value='';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
     await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-card').length===2`,'clearing restores both goal origins');continue;
    }
    // A phone's rows are mail rows (#9545): one cell each, no Server column or sort. What holds there: rows of both origins are listed and the Server filter in the panel narrows them (the columns are checked at 1280).
    if(width===390)await waitFor(`!!document.querySelector('#group-table-view tr.dt-mailed')||!!document.querySelector('#group-table-view th[data-key="server"]')||!!document.querySelector('#group-table-view .nl-row')||!!document.querySelector('#group-table-view .saved-ledger .sl-row')`,'the '+folder+' rows, as mail rows, ledger rows or a table',8000); // Artifacts rows come after the folder opens
    if(folder==='needs'||width===390&&await ev(`!!document.querySelector('#group-table-view tr.dt-mailed')`)){ // Needs you is the ledger at every width (v19): no Server column; rows of both computers and the Computer filter are what hold
     // The needs list draws mail rows only while it holds agents alone; a review file that arrives (a computer's files are read after its agents) turns the same rows into folded ones (#14300, found under load): count the rows of either layout, and take the first count once the list has stopped changing.
     const ROW=folder==='needs'?'.nl-row':'tbody tr.dt-row',rows=`document.querySelectorAll('#group-table-view ${ROW}').length`,pick=`[...document.querySelectorAll('.list-bar-field')].find(e=>e.querySelector('.list-bar-field-label')?.textContent.trim()==='Computer')?.querySelector('select')`;
     await waitFor(`${rows}>=2`,'rows of both origins in '+folder+' on a phone',8000);
     if(folder==='needs')await waitFor(`(()=>{const t=[...document.querySelectorAll('#group-table-view .nl-row')].map(r=>r.textContent);return t.some(x=>x.includes('Local agent'))&&t.some(x=>x.includes('Remote agent'));})()`,'rows of BOTH computers in needs on a phone (the local agent and the remote one; the remote one alone is two rows that the filter would not narrow)',8000);
     let all=await ev(rows);for(let i=0;i<8;i++){await new Promise(r=>setTimeout(r,350));/* sleep-ok: the list settles as the other computer's files arrive */const next=await ev(rows);if(next===all)break;all=next;}
     const TOG=`[...document.querySelectorAll('#group-table-view .list-bar-toggle, .inbox-folder-toolbar .list-bar-toggle')].find(b=>b.getClientRects().length)`;
     if(!(await ev(`!!(${TOG})`)))await ev(`document.querySelector('.nl-phone-count')?.click();true`); // the ledger's phone keeps its search and filters behind the count (v19, "Show Needs you search and filters")
     await waitFor(`!!(${TOG})`,'the Filters button in '+folder+' on a phone',5000);
     await ev(`(${TOG}).click();true`);
     await waitFor(`!!(${pick})&&(${pick}).getClientRects().length>0`,'Server filter in '+folder+' on a phone');
     await ev(`(()=>{const s=${pick};s.value='box-2';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
     if(folder==='needs')await waitFor(`(()=>{const t=[...document.querySelectorAll('#group-table-view .nl-row')].map(r=>r.textContent);return t.length>0&&t.some(x=>x.includes('Remote agent'))&&!t.some(x=>x.includes('Local agent'));})()`,'the Server filter narrows needs to the remote computer on a phone (no Local agent row left; a count taken before can be overtaken by a row that arrives later)');else await waitFor(`${rows}>0&&${rows}<${all}`,'the Server filter narrows '+folder+' on a phone');
     await ev(`(()=>{const s=${pick};s.value='';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
     assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),folder+': no horizontal overflow on a phone');
     continue;
    }
    if(folder==='saved'){ // the one Saved list is the Saved ledger (#22108): no table; each row's team link names its computer when there are two (a file's and a message's alike), and the Computer filter in the panel narrows it
     const R=`[...document.querySelectorAll('#group-table-view .saved-ledger .sl-row')]`,teams=`${R}.map(r=>r.querySelector('.sl-line2')?.textContent||'')`; // the team is a link at 1280 and plain text on a phone: the line names the computer either way
     await waitFor(`${teams}.some(t=>t.includes('This computer'))&&${teams}.some(t=>t.includes('Remote box'))`,'both origins in saved',8000);
     assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),'saved: no horizontal overflow');
     const TOG=`[...document.querySelectorAll('#group-table-view .list-bar-toggle, .inbox-folder-toolbar .list-bar-toggle')].find(b=>b.getClientRects().length)`,pick=`[...document.querySelectorAll('.list-bar-field')].find(e=>e.querySelector('.list-bar-field-label')?.textContent.trim()==='Computer')?.querySelector('select')`;
     await waitFor(`!!(${TOG})`,'the Filters button in saved',5000);await ev(`(${TOG}).click();true`);
     await waitFor(`!!(${pick})&&(${pick}).getClientRects().length>0`,'Server filter in saved');
     await ev(`(()=>{const s=${pick};s.value='box-2';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
     await waitFor(`${teams}.length>0&&${teams}.every(t=>t.includes('Remote box'))`,'Server filter narrows saved');
     await ev(`(()=>{const s=${pick};s.value='';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
     continue;
    }
    // Artifacts (#9408): a Computer column of its own (th data-key server) beside the plain Team, one line each; the row's hover and preview name it where a narrow list drops both; the Server filter stays in the panel
    const artifacts=folder==='artifacts',saved=folder==='saved',col=saved?'team':'server',is=t=>saved?`e.textContent.includes('${t}')`:`e.textContent==='${t}'`; // the one Saved list (#20508) names the computer inside its Team cell, as the Needs you card does, so its cells are read there
    if(!saved)await waitFor(`!!document.querySelector('#group-table-view th[data-key="server"]')`,'Server column in '+folder,5000);
    if(artifacts)assert.ok(await ev(`[...document.querySelectorAll('#group-table-view th[data-key="server"]')].every(h=>h.textContent.trim().startsWith('Computer'))&&[...document.querySelectorAll('#group-table-view td[data-key="team"]')].every(e=>!/This computer|Remote box/.test(e.textContent))`),'the column is called Computer and Team is the plain team name');
    if(['tasks','goals','needs'].includes(folder))assert.ok(await ev(`(()=>{const keys=[...document.querySelectorAll('#group-table-view th[data-key]')].map(e=>e.dataset.key);return keys.indexOf('server')>0&&keys.indexOf('server')===keys.indexOf('team')-1;})()`),'Server immediately precedes Team');
    if(folder.startsWith('chats'))assert.ok(await ev(`(()=>{const keys=[...document.querySelectorAll('#group-table-view th[data-key]')].map(e=>e.dataset.key);if(${JSON.stringify(folder)}==='chats-group')return keys.indexOf('when')<0&&keys.indexOf('server')===keys.indexOf('title')+1;return keys.indexOf('when')>=0&&keys.indexOf('server')===keys.indexOf('when')+1;})()`),'Server follows When (#8961: one line a chat, Title, Agent, When, then Server; Server and then Agent drop first)');
    const cells=`[...document.querySelectorAll('#group-table-view td[data-key="${col}"]')]`;
    await waitFor(`${cells}.some(e=>${is('This computer')})&&${cells}.some(e=>${is('Remote box')})`,'both origins in '+folder,8000);
    // one line a row on a phone (#8961, #8981, #8931): a chat, a Saved item and an artifact row drop their Server or Team column, and the computer stays on the row's hover (the title of its name); Needs you and Tasks keep Server
    const lean=artifacts||folder.startsWith('chats')||folder==='saved'||folder==='goals'; // Goals is one line a row on a phone too (#8960): its Server column gives way under 52 rem like the chats'
    if(width===390&&!lean)assert.ok(await ev(`${cells}.every(e=>e.getClientRects().length>0)`),'Server visible on phone');
    // #9426: the Team and Computer cells show their words whole at 1280 ("Remote team", "This computer", "Remote box" are not cut: scrollWidth within clientWidth), the Goal column giving way first
    if(artifacts&&width===1280)assert.ok(await ev(`(()=>{const cs=k=>[...document.querySelectorAll('#group-table-view td[data-key="'+k+'"]')].filter(e=>e.getClientRects().length);const whole=k=>cs(k).length>=2&&cs(k).every(e=>[e,...e.querySelectorAll('*')].every(x=>x.scrollWidth<=x.clientWidth+1));return whole('team')&&whole('server')&&cs('team').some(e=>e.textContent.includes('Remote team'))&&cs('server').some(e=>e.textContent.includes('This computer'));})()`),'artifacts 1280: Team (Remote team) and Computer (This computer, Remote box) are whole, not cut');
    // #9904: Needs you and Tasks at 1280 show Team (and Waiting) whole: the Team cell carries the computer too ("Remote team · Remote box") and was cut at 14 characters while Task, Agent and Folder had room to spare
    // the columns are laid out in pixels a moment after the rows appear (the table sizes itself, #12754): measure that layout, not the first one, or the check passes on a machine that is quick and fails on one that is not (#12905)
    if(folder==='tasks'&&width===1280)await waitFor(`!!document.querySelector('#group-table-view .dt-box.dt-sized')&&[...document.querySelectorAll('#group-table-view th[data-key]')].filter(h=>h.getClientRects().length).every(h=>h.getBoundingClientRect().width>0)`,folder+': the table is laid out in pixels',8000);
    // Only Waiting's accessible suffix is intentionally clipped to 1px; Team and every other descendant remain measured.
    if((folder==='needs'||folder==='tasks')&&width===1280)assert.ok(await ev(`(()=>{const cs=k=>[...document.querySelectorAll('#group-table-view td[data-key="'+k+'"]')].filter(e=>e.getClientRects().length);const whole=k=>cs(k).length>=2&&cs(k).every(e=>[e,...e.querySelectorAll('*')].filter(x=>k!=='waiting'||!x.classList.contains('sr-only')).every(x=>x.scrollWidth<=x.clientWidth+1));return whole('team')&&(${folder==='needs'}?whole('waiting'):true);})()`),folder+': Team'+(folder==='needs'?' and Waiting':'')+' are not cut at 1280');
    if(width===390&&lean)assert.ok(await ev(`${cells}.every(e=>e.getClientRects().length===0)&&[...document.querySelectorAll('#group-table-view tbody .dt-primary')].some(b=>/This computer|Remote box/.test(b.title))`),folder+': the column is dropped on a phone and the computer is on the row\'s hover');
    assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),'no horizontal overflow');
    const sortable=await ev(`(() => {const s=[...document.querySelectorAll('#group-table-view .dt-sortbar select')].find(s=>[...s.options].some(o=>o.value==='server'));if(s&&s.getClientRects().length){s.value='server';s.dispatchEvent(new Event('change',{bubbles:true}));return true;}const h=document.querySelector('#group-table-view th[data-key="server"]');const b=h?.querySelector('button');if(b){b.click();return true;}return false;})()`);
    if(!artifacts&&!folder.startsWith('chats'))assert.ok(sortable,'Server sort control in '+folder); // a chat row is one line with no sort controls (#8961): its order is the newest first
    if(!artifacts&&!folder.startsWith('chats'))await waitFor(`(()=>{const values=${cells}.map(e=>e.textContent);return values.length>1&&values.every((v,i)=>!i||values[i-1].localeCompare(v)<=0);})()`,'Server ascending order in '+folder);
    const shotDir=process.env.CORAL_SCREENSHOT_DIR||(process.env.RUNNER_TEMP&&path.join(process.env.RUNNER_TEMP,'out'));
    if(shotDir){fs.mkdirSync(shotDir,{recursive:true});for(const theme of ['light','dark']){await setTheme(ev,theme);fs.writeFileSync(path.join(shotDir,`inbox-server-${folder}-${width}-${theme}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}}
    await ev(`document.querySelector('#group-table-view .list-bar-toggle').click();true`);
    const select=`[...document.querySelectorAll('.list-bar-field')].find(e=>e.querySelector('.list-bar-field-label')?.textContent.trim()==='Computer')?.querySelector('select')`;
    await waitFor(`!!(${select})&&(${select}).getClientRects().length>0`,'Server filter in '+folder);
    if(shotDir&&['tasks','goals'].includes(folder)){for(const theme of ['light','dark']){await setTheme(ev,theme);fs.writeFileSync(path.join(shotDir,`inbox-server-filter-${folder}-${width}-${theme}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}}
    await ev(`(()=>{const s=${select};s.value='box-2';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
    await waitFor(`${cells}.length>0&&${cells}.every(e=>${is('Remote box')})`,'Server filter narrows '+folder);
    // Clear the choice before testing mode changes or the next folder.
    await ev(`(()=>{const s=${select};s.value='';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
    if(artifacts){
     // #8892: selecting one team removes its redundant Team column; Server and
     // its sort return. Clearing the team restores the cross-team layout (#8839).
     const team=`document.querySelector('#group-table-view #ia-team')`;
     await waitFor(`!!(${team})&&[...(${team}).options].some(o=>o.value==='same-team')`,'Artifacts Team filter choice');
     await ev(`(()=>{const s=${team};s.value='same-team';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
     await waitFor(`!!document.querySelector('#group-table-view th[data-key="server"]')&&!document.querySelector('#group-table-view th[data-key="team"]')`,'selected team shows Server instead of Team');
     const servers=`[...document.querySelectorAll('#group-table-view td[data-key="server"]')]`;
     await waitFor(`${servers}.length===1&&${servers}.every(e=>e.textContent==='This computer'&&e.getClientRects().length>0)`,'selected local team has its visible Server cell');
     // Use the phone's visible Sort by select, or the desktop's header button.
     assert.ok(await ev(`(()=>{const s=document.querySelector('#group-table-view .dt-sortbar select');if(s&&s.getClientRects().length){if(![...s.options].some(o=>o.value==='server'))return false;s.value='server';s.dispatchEvent(new Event('change',{bubbles:true}));return true;}const b=document.querySelector('#group-table-view th[data-key="server"] button.dt-sort');if(!b||!b.getClientRects().length)return false;b.click();return true;})()`),'selected team exposes a visible Server sort control');
     await waitFor(`document.querySelector('#group-table-view th[data-key="server"]')?.getAttribute('aria-sort')==='ascending'`,'selected team Server ascending sort');
     await ev(`(()=>{const s=document.querySelector('#group-table-view .dt-sortbar select');if(s&&s.getClientRects().length)document.querySelector('#group-table-view .dt-sortbar-dir').click();else document.querySelector('#group-table-view th[data-key="server"] button.dt-sort').click();return true;})()`);
     await waitFor(`document.querySelector('#group-table-view th[data-key="server"]')?.getAttribute('aria-sort')==='descending'`,'selected team Server descending sort');
     await ev(`(()=>{const s=${team};s.value='';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
     await waitFor(`!!document.querySelector('#group-table-view th[data-key="team"]')&&!!document.querySelector('#group-table-view th[data-key="server"]')`,'clearing team restores Team and its Computer column (#9408)');
     await waitFor(`${cells}.length===2&&${cells}.some(e=>e.textContent.includes('This computer'))&&${cells}.some(e=>e.textContent.includes('Remote box'))`,'clearing team restores both sources');
     assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .dt-sortbar select option')].some(o=>o.value==='server')`),false,'clearing team also removes Server from Sort by');
     console.log('PASS Artifacts team/Server column and sort round trip '+width);
    }
    console.log('PASS server '+folder+' '+width);
   }catch(e){failures.push(folder+' '+width+': '+e.message);console.error(failures.at(-1));}}
   if(width===1280){ // reads the Server cell of a chat row: a phone's mail rows have none (#9545)
   // Same id on two sources: a remote Inbox preview must not capture a local URL.
   await open('chats');
   await waitFor(`!![...document.querySelectorAll('#group-table-view tbody tr')].find(r=>r.querySelector('td[data-key="server"]')?.textContent==='Remote box')`,'remote chat row');
   await ev(`window.__serverReads=[];[...document.querySelectorAll('#group-table-view tbody tr')].find(r=>r.querySelector('td[data-key="server"]')?.textContent==='Remote box').querySelector('.dt-primary').click();true`);
   await waitFor(`window.__serverReads.includes('/api/remote/box-2/api/sessions/history/same-chat')&&window.__serverState.currentSession?.server==='box-2'`,'remote preview reads its server');
   await ev(`window.__serverReads=[];history.pushState({},'', '/chats/same-chat');window.dispatchEvent(new PopStateEvent('popstate'));true`);
   await waitFor(`window.__serverReads.includes('/api/sessions/history/same-chat')&&window.__serverState.currentSession?.server==='local'`,'local URL resets remote preview source');
   assert.ok(!(await ev(`window.__serverReads`)).includes('/api/remote/box-2/api/sessions/history/same-chat'),'local URL does not read the remote message page');
   }
   for(const mode of ['standalone','only-local']){
    await ev(`window.__serverState.hub=${mode==='only-local'};window.__serverState.servers=[{id:'local',status:'online'}];true`);
    for(const folder of folders){await open(folder);assert.equal(await ev(`!!document.querySelector('#group-table-view th[data-key="server"]')`),false,mode+' hides Server in '+folder);}
   }
  }
  assert.equal(failures.length,0,failures.join('\n'));
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
