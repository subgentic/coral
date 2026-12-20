// #27886: the configurable Agents grouping remains on phone; desktop Teams task splits are covered by desktop_teams_row_layout.
// #21685: Group by is three check boxes in the agent list's Display panel (Computer, Team, Task), all unticked until chosen, nesting computer, then team, then task. Task splits a scope into
// On a task / No task from the live row's board_task (a row shows #id title, "queued" when the task has not started) and follows a task being assigned or finished. The Operator's approved mock v4.
// Run against an isolated dev server, on the harness's stand-in agents and two computers.
const assert = require('node:assert/strict');
const { TOUCH_AREA } = require('./helpers/touch_area');
const fs = require('node:fs');
const { framesJs, coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

 const shots = process.env.CORAL_SCREENSHOT_DIR;
 const TWO = [{ id: 'm1', label: 'studio-mac', status: 'online' }, { id: 'm2', label: 'workstation', status: 'online' }];
 const task = (id, title, status = 'in_progress') => ({ id, title, status });
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  for (const [width, mobile, listId, barId] of [[390, true, 'mobile-agent-list', 'mobile-agent-list-bar']]) {
   await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile });
   await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
   await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveListLoaded', 'settings');
   await ev(`localStorage.clear(); localStorage.removeItem('coral-agent-grouping'); true`); // helpers/team_grouping.js seeds the old Team choice into a harness page: this suite meets the defaults
   // The scene is also what the mock answers, so a late read of the live list cannot undo it.
   const scene = () => ev(`(() => {
    T.state.hub = true; T.state.cloud = true; T.state.servers = ${JSON.stringify(TWO)}; T.state.liveSessions = []; window.__m.agents = {};
    window.__tasks = { 'Frontend Dev': ${JSON.stringify(task(21685, 'Sidebar: Group by Task'))}, 'Backend Dev': ${JSON.stringify(task(21701, 'Unassign notifies nobody'))}, 'QA Reviewer': ${JSON.stringify(task(21650, 'Windows cdp: settings oracle'))}, 'Docs Writer': ${JSON.stringify(task(4412, 'Pairing page wording', 'pending'))} };
    const base = window.__m.entry.__base || window.__m.entry, answer = a => ({ ...base.call(window.__m, a), board_task: window.__tasks[a.name] || null }); answer.__base = base; window.__m.entry = answer;
    const add = (name, server, team, extra = {}) => window.__m.add(name, 'P', 3, { sleeping: false, server, board_project: team, display_name: name, board_is_orchestrator: name === 'Orchestrator', ...extra });
    add('Orchestrator', 'm1', 'alpha'); add('Frontend Dev', 'm1', 'alpha'); add('Backend Dev', 'm1', 'alpha'); add('QA Reviewer', 'm1', 'alpha'); add('Security', 'm1', 'alpha');
    add('Docs Writer', 'm2', 'beta'); add('Hub Lead', 'm2', 'beta'); add('Scratch', 'm2', null);
    T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
   const root = `#${listId}`;
   const shot = async name => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await ev(framesJs(3)); fs.writeFileSync(`${shots}/${name}-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
   const heads = scope => ev(`[...document.querySelectorAll('${scope} .status-sub')].map(h => h.querySelector('.status-name').textContent + ' ' + h.querySelector('.session-group-count').textContent)`);
   const text = sel => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => e.textContent.replace(/\\s+/g, ' ').trim())`);
   const shown = sel => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length).map(e => e.textContent.replace(/\\s+/g, ' ').trim())`);
   await scene();
   await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
   await waitFor(`document.querySelectorAll('${root} .session-group-item').length===8`,'all eight agents appear through Teams and Projects');
   const alpha=`${root} .desktop-team-row:has(.desktop-team-fold[data-team$="/alpha"])`, beta=`${root} .desktop-team-row:has(.desktop-team-fold[data-team$="/beta"])`;
   assert.deepEqual(await heads(alpha),['On a task 3','No task 1'],'alpha retains three workers on a task and one without, excluding its lead');
   assert.deepEqual(await heads(beta),['On a task 1','No task 1'],'beta retains its task split');
   assert.ok((await text(`${alpha} .session-task-line`)).includes('#21685Sidebar: Group by Task'),'a row retains its task number and title');
   assert.deepEqual(await shown(`${beta} .status-queued`),['queued'],'pending task says queued exactly once');
   assert.equal(await ev(`[...document.querySelectorAll('${beta} .status-queued')].filter(e=>!e.getClientRects().length).every(e=>getComputedStyle(e).display==='none'||!!e.closest('[hidden]'))`),true,'hidden queued duplicates are not read');
   assert.equal((await text(`${alpha} .status-queued`)).length,0,'in-progress tasks do not say queued');
   assert.equal(await ev(`document.querySelectorAll('${root} .session-group-item[data-name="Scratch"]').length`),1,'the standalone agent remains in Projects once');
   await shot('shared-team-task');
   await ev(`window.__tasks['Security']=${JSON.stringify(task(21770,'Review the grouping'))};delete window.__tasks['Backend Dev'];true`);
   await ev(`window._coralLoadLiveSessions().then(()=>true)`);
   await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
   await waitFor(`(()=>{const r=[...document.querySelectorAll('${alpha} .session-group-item')];return !!r.find(e=>e.dataset.name==='Security')?.querySelector('.task-id-link')&&!r.find(e=>e.dataset.name==='Backend Dev')?.querySelector('.task-id-link')})()`,'task assignment and completion update the actual agent rows');
   assert.deepEqual(await heads(alpha),['On a task 3','No task 1'],'task assignment and completion preserve accurate per-team counts');
   const onTask=await ev(`(()=>{const h=[...document.querySelectorAll('${alpha} .status-sub')].find(e=>e.querySelector('.status-name')?.textContent==='On a task'),names=[];for(let e=h?.nextElementSibling;e&&!e.classList.contains('status-sub');e=e.nextElementSibling){const n=e.querySelector('.session-label-name');if(n)names.push(n.textContent)}return names})()`);
   assert.ok(onTask.includes('Security')&&!onTask.includes('Backend Dev'),'task membership follows reassignment');
   for(const saved of [false,true]) {
    await ev(`localStorage.setItem('coral-group-computer','${saved}');localStorage.setItem('coral-group-team','${saved}');localStorage.setItem('coral-group-task','${saved}');true`);
    await Page.navigate({url:process.env.CORAL_TEST_URL+'/'});await Page.loadEventFired();await install();await coralReady(ev, 'startup', 'liveListLoaded', 'settings');await scene();
    await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
    assert.equal(await ev(`document.querySelectorAll('${root} .desktop-team-row').length`),2,'saved grouping preferences cannot flatten or remove Teams');
    assert.equal(await ev(`[...document.querySelectorAll('${root} fieldset[data-group-by]')].filter(e=>e.getClientRects().length).length`),0,'removed grouping pills remain absent across reload');
    assert.equal(await ev(`document.querySelectorAll('${root} .session-group-item').length`),8,'all eight agent cards survive reload: '+JSON.stringify(await ev(`(()=>{const root=document.querySelector('#mobile-session-list');return {live:T.state.liveSessions.map(s=>[s.display_name,s.server,s.board_project]),folds:[...root.querySelectorAll('.desktop-team-fold')].map(b=>[b.dataset.team,b.getAttribute('aria-expanded')]),rows:[...root.querySelectorAll('.session-group-item')].map(r=>r.dataset.name),html:root.innerHTML}})()`)));
   }

  }
  console.log('group_by_task_browser: ok');
 } finally { try { client.close(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
