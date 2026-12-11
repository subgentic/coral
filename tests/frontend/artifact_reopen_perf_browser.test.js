// cdp-manual: populated viewer profiling diagnostic (#25508); run it with --only artifact_reopen_perf --timeout 2400
// Populated file-viewer reopen profile (#25508). Run explicitly through the CDP runner.
// Fixture background intervals and WebSocket deliveries pause only during the measurement;
// viewer one-shot timers, fetches, observers, animation frames and rendering remain active.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const CDP=require('./helpers/cdp');
const {coralReady,waitFor,waitStable,framesJs}=require('./helpers/wait');
const {liveSessions,killSessions,removeBoards}=require('./helpers/board_cleanup');
const BASE=require('./test_base').BASE;
const OUT=process.env.PERF_OUT||path.join(os.tmpdir(),'viewer-reopen-25508.json');
const AGENTS=24,POSTS=2000,TASKS=500,ASKS=300,TEAMS=['aurora','basalt','cobalt'];
const out={base:process.env.PERF_REVISION||'viewer candidate on 69407e587c + 1170a03cfe',seed:{agents:AGENTS,posts:POSTS,tasks:TASKS,asks:ASKS},samples:[]};
const log=(...a)=>{console.log(...a);if(process.env.PERF_LOG)fs.appendFileSync(process.env.PERF_LOG,a.join(' ')+'\n');};
const PRE=`(()=>{
 window.__perfPause=false;window.__perfFlight=0;window.__perfDropped={intervals:0,ws:0};
 const interval=window.setInterval;
 window.setInterval=(fn,ms,...args)=>interval(()=>{if(window.__perfPause){window.__perfDropped.intervals++;return;}if(typeof fn==='function')fn(...args);},ms);
 const WS=window.WebSocket;
 window.WebSocket=class extends WS{constructor(...args){super(...args);this.addEventListener('message',e=>{if(window.__perfPause){window.__perfDropped.ws++;e.stopImmediatePropagation();}});}};
 const F=window.fetch;window.fetch=async(...args)=>{window.__perfFlight++;try{return await F(...args);}finally{window.__perfFlight--;}};
 window.__perfMut=performance.now();new MutationObserver(()=>window.__perfMut=performance.now()).observe(document,{subtree:true,childList:true,characterData:true});
})()`;
(async()=>{
 const client=await CDP({port:Number(process.env.CDP_PORT)}),{Page,Runtime,Emulation,Performance,Profiler,Tracing}=client;
 const ev=async expression=>{const r=await Runtime.evaluate({expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const api=(method,p,body)=>ev(`fetch(${JSON.stringify(p)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body===undefined?'undefined':JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json().catch(()=>null)}))`);
 const metrics=async()=>Object.fromEntries((await Performance.getMetrics()).metrics.map(m=>[m.name,m.value]));
 let before=[],boards=[],beforeJobs=[];const dirs=[];
 try{
 await Page.enable();await Runtime.enable();await Performance.enable();await Profiler.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRE});
 await Page.navigate({url:BASE});await Page.loadEventFired();await coralReady(ev);before=await liveSessions(ev);beforeJobs=(await api('GET','/api/scheduled/jobs')).data?.jobs||[];
    // ---------- seed
    const mkdir = i => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coral-p25435-'))); dirs.push(d); return d; };
    await Page.navigate({ url: BASE }); await Page.loadEventFired();
    await coralReady(ev);
    log('seeding agents');
    const boardIds = {};
    const launch = async i => { const team = TEAMS[i % 3]; const body = { working_dir: mkdir(i), agent_type: 'claude', display_name: `Agent ${String(i + 1).padStart(2, '0')}` };
        if (boardIds[team]) body.board_id = boardIds[team]; else body.board_name = team;
        const r = await api('POST', '/api/sessions/launch', body); if (r.status >= 300) throw Error('launch ' + i + ' ' + JSON.stringify(r).slice(0, 300)); return r; };
    for (let i = 0; i < 3; i++) { const r = await launch(i); const d = r.data || {}; boardIds[TEAMS[i % 3]] = d.board_id || (d.board && d.board.id) || null; if (!boardIds[TEAMS[i % 3]]) { const b = await api('GET', '/api/board/projects'); log('board id not in launch answer', JSON.stringify(d).slice(0, 300), JSON.stringify(b.data).slice(0, 300)); } }
    for (let i = 3; i < AGENTS; i += 6) { await Promise.all(Array.from({ length: Math.min(6, AGENTS - i) }, (_, k) => launch(i + k))); log('launched', Math.min(AGENTS, i + 6)); }
    await waitFor(ev, `(window._coralGetLiveSessions?.() || []).length >= ${AGENTS}`, 'seeded agents', {timeout:90000});
    const PROJ = [...new Set(await ev(`(window._coralGetLiveSessions?.() || []).map(s => s.board_project).filter(Boolean)`))]; out.boards = PROJ; log('boards', JSON.stringify(PROJ));
    log('seeding posts, tasks, asks');
    await ev(`(async () => { const post = (p, b) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
        const teams = ${JSON.stringify(PROJ)};
        for (const t of teams) { await post('/api/board/' + t + '/subscribe', { subscriber_id: 'Operator', job_title: 'Operator' }); await post('/api/board/' + t + '/subscribe', { subscriber_id: 'Dev One', job_title: 'Developer' }); }
        for (let i = 0; i < ${POSTS}; i += 10) await Promise.all(Array.from({ length: 10 }, (_, k) => { const n = i + k; return post('/api/board/' + teams[n % 3] + '/messages', { subscriber_id: n % 20 < 10 ? 'Operator' : 'Dev One', content: 'Board message ' + n + ' about handler_' + (n % 37) + ': the retry budget is per call, **not** per run; see \`internal/server/x.go\` for the loop.' }); }));
        const pri = ['low', 'medium', 'high', 'critical'];
        for (let i = 0; i < ${TASKS}; i += 10) await Promise.all(Array.from({ length: 10 }, (_, k) => { const n = i + k; return post('/api/board/' + teams[n % 3] + '/tasks', { title: 'Task ' + n + ': tidy handler_' + (n % 37), body: 'Detail for task ' + n + '. '.repeat(20), priority: pri[n % 4], created_by: 'Operator' }); }));
        for (let i = 0; i < ${ASKS}; i += 10) await Promise.all(Array.from({ length: 10 }, (_, k) => { const n = i + k; return post('/api/board/' + teams[n % 3] + '/messages', { subscriber_id: 'Dev One', ask: true, content: '@Operator question ' + n + ': keep the old handler or replace it?' }); }));
        return true; })()`);
    const live = await ev(`(window._coralGetLiveSessions?.() || []).length`);
    const needs = await api('GET', '/api/needs-you');
    out.seeded = { liveSessions: live, needsYou: needs.data && (needs.data.items ? needs.data.items.length : Array.isArray(needs.data) ? needs.data.length : Object.keys(needs.data)) };
    log('seeded', JSON.stringify(out.seeded));
    // one real file for the viewer
    let fileHex = null;
    try {
        const body = '# Perf doc\n\n' + Array.from({ length: 400 }, (_, i) => `## Section ${i}\n\nParagraph ${i} with **bold**, \`code\` and a [link](https://example.com/${i}).\n\n| a | b | c |\n|---|---|---|\n| ${i} | x | y |\n`).join('\n');
        const r = await ev(`(async () => { const s = (window._coralGetLiveSessions?.() || [])[0]; const res = await fetch('/api/board/' + encodeURIComponent(s.board_project) + '/operator-artifacts?session_id=' + encodeURIComponent(s.session_id), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': 'perf-doc-25435.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: ${JSON.stringify(body)} }); return { status: res.status, text: (await res.text()).slice(0, 400) }; })()`);
        const m = /([0-9a-f]{64})/.exec(r.text); fileHex = m && m[1]; out.fileUpload = fileHex ? 'ok ' + body.length + ' bytes' : 'failed: ' + JSON.stringify(r);
    } catch (e) { out.fileUpload = 'failed ' + e.message; }


 boards=PROJ;
 const sess=await ev(`(window._coralGetLiveSessions?.()||[])[0]`);
 assert.ok(fileHex,'uploaded document digest');
 for(const width of [1280,390])for(const rate of [1,4]){
  await Emulation.setDeviceMetricsOverride({width,height:width===390?844:800,deviceScaleFactor:width===390?2:1,mobile:width===390});
  await Emulation.setTouchEmulationEnabled({enabled:width===390});await Emulation.setCPUThrottlingRate({rate});
  await Page.navigate({url:BASE});await Page.loadEventFired();await coralReady(ev);
  // Preserve the original 1,500-turn transcript shape, including stable keys/timestamps.
  await ev(String.raw`(()=>{const F=window.fetch;window.fetch=async(u,o)=>{const url=new URL(String(u),location.origin);if(/\/api\/sessions\/live\/[^/]+\/chat$/.test(url.pathname)){const r=await F(u,o),j=await r.clone().json(),msgs=Array.from({length:1500},(_,i)=>({...i%2?{type:'assistant',text:'Reply '+i+' with **markdown**, '+String.fromCharCode(96)+'code'+String.fromCharCode(96)+' and a list:\n- one\n- two\n\n'+'More text. '.repeat(20)}:{type:'user',content:'Question '+i},key:'k'+i,timestamp:new Date(Date.UTC(2026,11,9,0,0,i)).toISOString()}));return new Response(JSON.stringify({...j,messages:Number(url.searchParams.get('after')||0)===0?msgs:[],total:1500,start:0,has_more:false}),{headers:{'Content-Type':'application/json'}});}return F(u,o);};return true;})()`);
  await ev(`window.selectLiveSession(${JSON.stringify(sess.name)},${JSON.stringify(sess.agent_type||'claude')},${JSON.stringify(sess.session_id)},'');true`);
  await coralReady(ev,'agentSelected',sess.session_id);
  await waitFor(ev,`document.getElementById('live-history-messages')?.children.length>500`,'long chat rendered',{timeout:180000});
  await ev(`window.__perfPause=true;true`);
  await waitFor(ev,`window.__perfFlight===0`,'fixture requests drained',{timeout:180000});
  await waitStable(ev,`document.getElementsByTagName('*').length`,'populated fixture DOM',200,{timeout:180000});
  assert.equal(await ev(`document.getElementById('live-history-messages').children.length`),1500,'same transcript size in every matrix cell');
  const fixture=await ev(`({elements:document.getElementsByTagName('*').length,chatChildren:document.getElementById('live-history-messages').children.length})`);
  for(let step=0;step<20;step++){await ev(`document.getElementById('live-history-messages').scrollTop-=800;true`);await ev(framesJs(1));}
  // Warm lazy viewer modules, then close using its real handler before measuring reopen.
  const open=`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${fileHex}',{filename:'perf-doc-25435.md'}))`;
  const ready=`(()=>{const d=document.getElementById('artifact-viewer');return d&&!d.hidden&&!d.dataset.contentPending&&d.querySelectorAll('.artifact-viewer-markdown h2').length===400})()`;
  const settle=()=>waitFor(ev,`window.__perfFlight===0&&performance.now()-window.__perfMut>=200`,'viewer settled',{timeout:360000});
  for(let sample=1;sample<=Number(process.env.PERF_SAMPLES||1);sample++){
  await ev(open);await waitFor(ev,ready,'warm document ready',{timeout:360000});await settle();
  await ev(`document.querySelector('.artifact-viewer-close').click();true`);await waitFor(ev,`document.getElementById('artifact-viewer').hidden`,'viewer closed',{timeout:10000});await settle();
  const trace=[];const listener=e=>trace.push(...e.value);Tracing.dataCollected(listener);
  await Tracing.start({categories:'devtools.timeline,disabled-by-default-devtools.timeline.stack',options:'record-as-much-as-possible'});
  await Profiler.start();const m0=await metrics();
  await ev(`window.__reopenStart=performance.now();true`);await ev(open);await waitFor(ev,ready,'reopened document ready',{timeout:360000});
  const drawnMs=await ev(`performance.now()-window.__reopenStart`);await settle();await ev(framesJs(2));
  const end=await ev(`({settledMs:Math.max(0,window.__perfMut-window.__reopenStart),observedMs:performance.now()-window.__reopenStart,dropped:window.__perfDropped,headings:document.querySelectorAll('.artifact-viewer-markdown h2').length,tables:document.querySelectorAll('.artifact-viewer-markdown table').length})`),m1=await metrics();
  const {profile}=await Profiler.stop();const done=new Promise(resolve=>Tracing.tracingComplete(resolve));await Tracing.end();await done;
  const delta={};for(const k of ['TaskDuration','ScriptDuration','RecalcStyleDuration','LayoutDuration'])delta[k+'Ms']=(m1[k]-m0[k])*1000;
  delta.recalcs=m1.RecalcStyleCount-m0.RecalcStyleCount;
  const groups=new Map();for(const e of trace){if(e.name!=='UpdateLayoutTree')continue;const stack=e.args?.beginData?.stackTrace||[],key=stack.slice(0,3).map(f=>`${f.functionName} ${f.url.split('/').pop()}:${f.lineNumber}:${f.columnNumber}`).join(' <- ')||'(browser frame)';const v=groups.get(key)||{count:0,ms:0};v.count++;v.ms+=(e.dur||0)/1000;groups.set(key,v);}
  const result={width,rate,sample,fixture,drawnMs,...end,...delta,forcedCallers:[...groups].map(([caller,v])=>({caller,...v}))};out.samples.push(result);log(JSON.stringify(result));
  fs.writeFileSync(OUT,JSON.stringify(out,null,2));fs.writeFileSync(OUT+`.${width}x${rate}.profile.json`,JSON.stringify(profile));
  for(const file of ['artifact_comments.js','artifact_viewer.js','app.js']){const url=profile.nodes.map(n=>n.callFrame.url).find(u=>u.endsWith('/'+file));if(url)fs.writeFileSync(OUT+'.'+file,await ev('fetch('+JSON.stringify(url)+').then(r=>r.text())'));}
  if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,`reopen-${width}x${rate}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
  assert.equal(end.headings,400);assert.equal(end.tables,400);assert.ok(Number.isFinite(end.settledMs));
  await ev(`document.querySelector('.artifact-viewer-close').click();true`);
  }
 }
 console.log('PASS populated viewer reopen has a drawn and settled measurement at 1280/390 x1/x4');
 }finally{
  await Emulation.setCPUThrottlingRate({rate:1}).catch(()=>{});
  await killSessions(ev,(await liveSessions(ev)).filter(s=>!before.some(b=>b.id===s.id)));
  for(const job of (await api('GET','/api/scheduled/jobs')).data?.jobs||[])if(!beforeJobs.some(b=>b.id===job.id))await api('DELETE','/api/scheduled/jobs/'+job.id);
  await removeBoards(ev,boards);for(const d of dirs)fs.rmSync(d,{recursive:true,force:true});fs.writeFileSync(OUT,JSON.stringify(out,null,2));await client.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
