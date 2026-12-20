// Task #23895: pin an agent under its team's orchestrator. In the team view grouped by task, the row menu's Pin keeps the agent right under the orchestrator (above On a task / No task), in the
// order pinned, with a small pin mark, whatever its status; the pin is saved on the server (the pinned_agents setting), so it holds after a reload; Unpin puts it back in its group; a pinned
// agent that is asleep stays pinned, and one that is archived drops out. The live list is a fixture (the same stub as agent_list_compact); the settings are the isolated server's own.
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const CDP_PORT = parseInt(process.env.CDP_PORT || '9222', 10);
const results = []; const check = (l, c, d) => { const v = c ? 'PASS' : 'FAIL'; results.push(v); console.log(`[${v}] ${l}${d !== undefined ? ' — ' + d : ''}`); };
const U = () => require('crypto').randomUUID();
const O = U(), D = U(), F = U(), Q = U(), S = U();
const TEAM = 'pin-team';
const base = { agent_type: 'claude', working_directory: '/repo/pin', board_project: TEAM, context_pct: 10 };
const task = (id, title, status = 'in_progress') => ({ board_task: { id, title, status } });
const SESSIONS = [
  { ...base, name: 'pin-o', display_name: 'Orchestrator', session_id: O, working: true, summary: 'Planning', ...task(1, 'Plan the release') },
  { ...base, name: 'pin-d', display_name: 'DevOps Engineer', session_id: D, working: true, summary: 'Building', ...task(7, 'Ship the build') },
  { ...base, name: 'pin-f', display_name: 'FD Teams UI', session_id: F, working: true, summary: 'Sidebar', ...task(8, 'Pin agents') },
  { ...base, name: 'pin-q', display_name: 'QA Reviewer', session_id: Q, summary: '' },
  { ...base, name: 'pin-s', display_name: 'Sleeper', session_id: S, sleeping: true, status: 'Sleeping', summary: '' },
];
const STUB = `
  window.__fixture = ${JSON.stringify(SESSIONS)};
  (function(){ const Real = window.WebSocket; function Dead(u){ this.url=String(u); this.readyState=3; /* CLOSED: a stand-in that never opens; at 0 the harness waited 10 s per load for it to open, task #27570 */ } Dead.prototype.send=function(){}; Dead.prototype.close=function(){}; Dead.prototype.addEventListener=function(){}; Dead.prototype.removeEventListener=function(){};
    function W(u,p){ if (/\\/ws\\/coral(\\?|$)/.test(String(u))) return new Dead(u); return p===undefined? new Real(u): new Real(u,p); } W.prototype=Real.prototype; W.CONNECTING=0; W.OPEN=1; W.CLOSING=2; W.CLOSED=3; window.WebSocket=W; })();
  window.__origFetch = window.fetch.bind(window);
  window.fetch = (url, opts) => { const u=String(url); const path=u.replace(/^https?:\\/\\/[^/]+/,'').split('?')[0]; const m=((opts&&opts.method)||'GET').toUpperCase();
    if (path==='/api/sessions/live' && m==='GET') { window.__liveListServed=(window.__liveListServed||0)+1; return Promise.resolve(new Response(JSON.stringify(window.__fixture),{status:200,headers:{'Content-Type':'application/json'}})); }
    return window.__origFetch(url, opts); };`;
async function run() {
  const client = await CDP({ port: CDP_PORT }); const { Page, Runtime, Emulation } = client;
  await Promise.all([Page.enable(), Runtime.enable()]);
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

  await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
  await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/team_grouping').SOURCE }); // the Team view
  const ev = async (x) => { const r = await Runtime.evaluate({ expression: x, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error('page eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const { waitFor } = require('./helpers/wait').bind((x) => ev(x));
  const until = (expression, what, timeout = 6000) => waitFor(expression, what, { soft: true, timeout });
  const shot = require('./helpers/scene_shots')(Page, 'agent-pin');
  const guard = await require('./helpers/settings_guard').guardSettings();
  const put = (body) => ev(`window.__origFetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`);
  const boot = async (w, h, mobile) => {
    await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
    await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
    await until(`typeof window._coralSetLiveSessions === 'function'`, 'the app hooks', 10000);
    await ev(`(async () => { await (await import((window.__coralStatic||'/static/')+'modals.js')).loadSettings(); localStorage.setItem('coral-group-team','true'); localStorage.setItem('coral-group-task','true'); localStorage.setItem('coral-sleeping-expanded:${TEAM}','true'); window.switchNavTab('agents'); window._coralSetLiveSessions(JSON.parse(JSON.stringify(window.__fixture))); return true; })()`);
    if (!mobile) { // Desktop defaults to Teams (#27886): open the folded team so its agent rows are rendered.
      await until(`!!document.querySelector('#live-sessions-list .desktop-team-fold[data-team="${TEAM}"]')`, 'the desktop team fold', 8000);
      await ev(`(() => { const f = document.querySelector('#live-sessions-list .desktop-team-fold[data-team="${TEAM}"][aria-expanded="false"]'); if (f) f.click(); document.activeElement?.blur(); return true; })()`);
    }
    if (mobile) await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
    await until(`document.querySelectorAll('${LIST(mobile)} .session-group-item').length >= 5`, 'the five rows', 8000); // LIST: the desktop list is #live-sessions-list; the old #live-session-list matched nothing, so each desktop boot waited out the 8 s (task #27570)
  };
  const LIST = (mobile) => mobile ? '#mobile-session-list' : '#live-sessions-list';
  // The rows of the team in order, with the group heads between them: [sid or 'head:On a task']
  const order = (mobile) => ev(`Array.from(document.querySelectorAll('${LIST(mobile)} .session-group-item, ${LIST(mobile)} .status-sub')).map(n => n.classList.contains('status-sub') ? 'head:' + n.textContent.replace(/[0-9\\s]+$/,'').trim() : n.dataset.sessionId)`);
  const menuText = (sid, mobile) => ev(`(async () => { window.closeSidebarKebabs(); const row = document.querySelector('${LIST(mobile)} [data-session-id="${sid}"]'); const kb = row.querySelector('.sidebar-kebab-btn'); await window.toggleSidebarKebab(kb); return Array.from(row.querySelectorAll('.sidebar-kebab-menu .overflow-menu-item')).map(i => i.textContent.trim()); })()`); // the menu is drawn and its Pin item added when it opens
  const clickItem = (sid, mobile) => ev(`(() => { const row = document.querySelector('${LIST(mobile)} [data-session-id="${sid}"]'); const it = row.querySelector('.sidebar-kebab-menu [data-on-click="agent-pin"]'); it.click(); return true; })()`);
  const savedPins = () => ev(`window.__origFetch('/api/settings').then(r => r.json()).then(j => JSON.parse((j.settings || j).pinned_agents || '[]'))`);
  const hasMark = (sid, mobile) => ev(`!!document.querySelector('${LIST(mobile)} [data-session-id="${sid}"] .row-pin-mark')`);
  try {
    await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); // the stub (and so __origFetch) is in a page only once it is loaded
    await put({ pinned_agents: '' });
    await boot(1280, 900, false);
    let o = await order(false);
    check('1 no pins: the orchestrator, then On a task (DevOps, FD), then No task (QA), then Sleeping (Sleeper); nothing changed', JSON.stringify(o) === JSON.stringify([O, 'head:On a task', D, F, 'head:No task', Q, 'head:Sleeping', S]), JSON.stringify(o));
    await shot('1280-before');
    const m0 = await menuText(D, false);
    check('2 a worker\'s row menu offers Pin; the orchestrator\'s does not', m0.some(t => /^Pin/.test(t)) && !(await menuText(O, false)).some(t => /^Pin|^Unpin/.test(t)), JSON.stringify(m0));
    await menuText(D, false); await clickItem(D, false);
    await until(`!!document.querySelector('#live-sessions-list [data-session-id="${D}"] .row-pin-mark')`, 'the pin mark');
    o = await order(false);
    check('3 Pin: DevOps sits right under the orchestrator, above On a task, with a pin mark; its task line still shows', JSON.stringify(o) === JSON.stringify([O, D, 'head:On a task', F, 'head:No task', Q, 'head:Sleeping', S]) && await hasMark(D, false) && await ev(`!!document.querySelector('#live-sessions-list [data-session-id="${D}"] .session-task-line')`), JSON.stringify(o));
    // Task #28048 (beta walk #28040, finding 5: "after the click Lead just moved ... with no pin mark or message"): the approved list shows no pin at rest (#27667), so Pin and Unpin say what they did
    // in a short notice with Undo, as the chat bell's pause does (#28045).
    const toast = re => `[...document.querySelectorAll('#toast-host .toast')].find(t => ${re}.test(t.textContent))`;
    const toastOf = async re => { await until(`!!${toast(re)}`, 'the notice ' + re); return ev(`(() => { const t = ${toast(re)}; return t ? { text: (t.querySelector('.toast-message') || t).textContent.trim(), undo: [...t.querySelectorAll('button')].some(b => b.textContent.trim() === 'Undo') } : null; })()`); };
    const t1 = await toastOf('/is pinned under the orchestrator/');
    check('3b Pin says so: "DevOps Engineer is pinned under the orchestrator." with Undo', !!t1 && t1.text === 'DevOps Engineer is pinned under the orchestrator.' && t1.undo, JSON.stringify(t1));
    await ev(`[...(${toast('/is pinned under the orchestrator/')}).querySelectorAll('button')].find(b => b.textContent.trim() === 'Undo').click(); true`);
    await until(`!document.querySelector('#live-sessions-list [data-session-id="${D}"] .row-pin-mark')`, 'Undo unpins');
    o = await order(false);
    check('3c Undo puts DevOps back in its group', JSON.stringify(o) === JSON.stringify([O, 'head:On a task', D, F, 'head:No task', Q, 'head:Sleeping', S]), JSON.stringify(o));
    await ev(`document.querySelectorAll('#toast-host .toast').forEach(t => t.remove()); true`);
    await menuText(D, false); await clickItem(D, false);
    await until(`!!document.querySelector('#live-sessions-list [data-session-id="${D}"] .row-pin-mark')`, 'the pin mark again');
    await until(`window.__origFetch('/api/settings').then(r => r.json()).then(j => JSON.parse((j.settings || j).pinned_agents || '[]').length > 0)`, 'the pin saved on the server'); // the save is sent after the list redraws
    const pins = await savedPins();
    check('4 the pin is saved on the server: one { team, id } for DevOps', pins.length === 1 && pins[0].id === D && typeof pins[0].team === 'string' && pins[0].team.includes(TEAM), JSON.stringify(pins));
    await ev(`(() => { const f = JSON.parse(JSON.stringify(window.__fixture)); f.find(s => s.session_id === '${D}').working = false; f.find(s => s.session_id === '${D}').board_task = null; f.find(s => s.session_id === '${D}').waiting_for_input = true; window._coralSetLiveSessions(f); return true; })()`);
    await until(`document.querySelector('#live-sessions-list [data-session-id="${D}"]')`, 'the row again');
    o = await order(false);
    check('5 after its status changes (no task, needs you) DevOps is still right under the orchestrator', o[1] === D && await hasMark(D, false), JSON.stringify(o));
    await ev(`window._coralSetLiveSessions(JSON.parse(JSON.stringify(window.__fixture))); true`);
    await menuText(F, false); await clickItem(F, false);
    await until(`!!document.querySelector('#live-sessions-list [data-session-id="${F}"] .row-pin-mark')`, 'the second pin mark');
    o = await order(false);
    check('6 a second pin goes after the first (the order pinned)', JSON.stringify(o.slice(0, 3)) === JSON.stringify([O, D, F]) && o.indexOf('head:On a task') === -1 || o.indexOf('head:On a task') > 2, JSON.stringify(o));
    await boot(1280, 900, false);
    o = await order(false);
    check('7 after a reload both stay pinned, in that order', JSON.stringify(o.slice(0, 3)) === JSON.stringify([O, D, F]) && await hasMark(D, false) && await hasMark(F, false), JSON.stringify(o));
    await shot('1280-after');
    // #27801: the blue pin is an actual pointer target, not just a decorative mark.
    const pinPoint = await ev(`(() => { const e = document.querySelector('#live-sessions-list [data-session-id="${D}"]'); e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
    await client.Input.dispatchMouseEvent({type:'mouseMoved', ...pinPoint});
    await ev(require('./helpers/wait').framesJs(2));
    const markPoint = await ev(`(() => { const b = document.querySelector('#live-sessions-list [data-session-id="${D}"] .row-pin-mark').getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
    await client.Input.dispatchMouseEvent({type:'mousePressed',button:'left',clickCount:1,...markPoint});
    await client.Input.dispatchMouseEvent({type:'mouseReleased',button:'left',clickCount:1,...markPoint});
    await until(`!document.querySelector('#live-sessions-list [data-session-id="${D}"] .row-pin-mark')`, 'clicking the pin removes it');
    check('27801 clicking the blue pin unpins DevOps', !(await hasMark(D, false)));
    await until(`window.__origFetch('/api/settings').then(r=>r.json()).then(j=>!JSON.parse(j.settings.pinned_agents||'[]').some(p=>p.id==='${D}'))`, 'unpin saved');
    await menuText(D, false); await clickItem(D, false);
    await until(`!!document.querySelector('#live-sessions-list [data-session-id="${D}"] .row-pin-mark')`, 'repinned for menu check');
    const m1 = await menuText(D, false);
    check('8 a pinned agent\'s menu says Unpin', m1.some(t => t === 'Unpin'), JSON.stringify(m1));
    await clickItem(D, false);
    await until(`!document.querySelector('#live-sessions-list [data-session-id="${D}"] .row-pin-mark')`, 'the pin mark gone');
    const t2 = await toastOf('/is unpinned/');
    check('9b Unpin says so: "DevOps Engineer is unpinned." with Undo', !!t2 && t2.text === 'DevOps Engineer is unpinned.' && t2.undo, JSON.stringify(t2));
    o = await order(false);
    check('9 Unpin returns the agent to its group; the other stays pinned', JSON.stringify(o.slice(0, 2)) === JSON.stringify([O, F]) && o.includes(D) && o.indexOf(D) > o.indexOf('head:No task') - 3 && !(await hasMark(D, false)), JSON.stringify(o));
    // asleep stays pinned; archived drops out
    await menuText(S, false); await clickItem(S, false);
    await until(`!!document.querySelector('#live-sessions-list [data-session-id="${S}"] .row-pin-mark')`, 'the asleep agent pinned');
    o = await order(false);
    check('10 an asleep agent can be pinned and is shown under the orchestrator (not folded away)', o.slice(0, 3).includes(S) && o.slice(0, 3).includes(F), JSON.stringify(o));
    await ev(`(() => { const f = JSON.parse(JSON.stringify(window.__fixture)); const s = f.find(x => x.session_id === '${S}'); s.archived = true; window._coralSetLiveSessions(f); return true; })()`);
    await until(`!document.querySelector('#live-sessions-list [data-session-id="${S}"] .row-pin-mark')`, 'the archived pin dropped');
    o = await order(false);
    check('11 an archived pinned agent drops out of the pinned rows', !(await hasMark(S, false)) && o[1] === F, JSON.stringify(o));
    // the phone: the pin holds there too (it is the server's setting); its row menu says Unpin
    await put({ pinned_agents: JSON.stringify([{ team: pins[0].team, id: D }, { team: pins[0].team, id: F }]) });
    await boot(390, 800, true);
    const mo = await order(true);
    check('12 390 px: the saved pins are under the orchestrator on the phone, with their marks', JSON.stringify(mo.slice(0, 3)) === JSON.stringify([O, D, F]) && await hasMark(D, true) && await hasMark(F, true), JSON.stringify(mo));
    await shot('390-after');
    const mm = await menuText(D, true);
    check('13 390 px: a pinned agent\'s row menu says Unpin', mm.some(t => t === 'Unpin'), JSON.stringify(mm));
    const tap = await ev(`(() => { const b = document.querySelector('#mobile-session-list [data-session-id="${D}"] .sidebar-kebab-btn').getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; })()`);
    check('14 390 px: the row\'s menu button keeps its 44 px target', tap[0] >= 44 && tap[1] >= 44, JSON.stringify(tap));
    await clickItem(D, true);
    await until(`!document.querySelector('#mobile-session-list [data-session-id="${D}"] .row-pin-mark')`, 'phone menu unpins');
    check('27801 phone menu unpins', !(await hasMark(D, true)));
    await until(`window.__origFetch('/api/settings').then(r=>r.json()).then(j=>!JSON.parse(j.settings.pinned_agents||'[]').some(p=>p.id==='${D}'))`, 'phone unpin saved');
    await boot(390, 800, true);
    check('27801 phone unpin survives reload', !(await hasMark(D, true)));
    await menuText(D, true); await clickItem(D, true);
    await until(`!!document.querySelector('#mobile-session-list [data-session-id="${D}"] .row-pin-action')`, 'phone repin');
    await ev(`document.querySelector('#mobile-session-list [data-session-id="${D}"] .row-pin-action').focus(); true`);
    await client.Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',text:'\r',windowsVirtualKeyCode:13});
    await client.Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await until(`!document.querySelector('#mobile-session-list [data-session-id="${D}"] .row-pin-mark')`, 'keyboard unpin');
    check('27801 keyboard pin-button unpin', !(await hasMark(D, true)));
    // #27801: A1 Teams section, rather than the plain Agents list.
    for (const mobile of [false]) {
      await boot(mobile ? 390 : 1280, 900, mobile);
      await ev(`localStorage.setItem('coral-desktop-agent-view','teams'); localStorage.setItem('coral-phone-agents-view','teams'); window.switchNavTab('${mobile ? 'home' : 'agents'}'); window._coralSetLiveSessions(JSON.parse(JSON.stringify(window.__fixture))); true`);
      await ev(`window.__fixture.find(s=>s.session_id==='${D}').working=false; window.__fixture.find(s=>s.session_id==='${D}').status='task_idle'; window._coralSetLiveSessions(JSON.parse(JSON.stringify(window.__fixture))); true`);
      const fold = mobile ? '#mobile-session-list .desktop-team-fold' : '#live-sessions-list .desktop-team-fold';
      await until(`!!document.querySelector('${fold}')`, 'A1 team header');
      await ev(`(() => { const b=document.querySelector('${fold}'); if(b.getAttribute('aria-expanded')!=='true') b.click(); return true; })()`);
      const scope = mobile ? '#mobile-session-list .desktop-team-agents' : '#live-sessions-list .desktop-team-agents';
      await until(`!!document.querySelector('${scope} [data-session-id="${D}"] .sidebar-kebab-btn')`, 'nested team agent More');
      const menu = await ev(`(async () => { const b=document.querySelector('${scope} [data-session-id="${D}"] .sidebar-kebab-btn'); await window.toggleSidebarKebab(b); return [...b.nextElementSibling.querySelectorAll('.overflow-menu-item')].map(e=>e.textContent.trim()); })()`);
      check('27801 A1 nested team menu has Pin/Unpin at '+(mobile?390:1280), menu.some(t=>t==='Unpin'||t==='Pin to the orchestrator'), JSON.stringify(menu));
      await ev(`window.closeSidebarKebabs(); localStorage.setItem('coral-desktop-agent-view','agents'); localStorage.setItem('coral-phone-agents-view','agents'); true`);
    }
    // no pins: nothing changes
    await put({ pinned_agents: '' });
    await boot(1280, 900, false);
    o = await order(false);
    check('15 with no pins the list is as it was', JSON.stringify(o) === JSON.stringify([O, 'head:On a task', D, F, 'head:No task', Q, 'head:Sleeping', S]) && !(await ev(`!!document.querySelector('.row-pin-mark')`)), JSON.stringify(o));
    // task #23981: another browser pinned an agent since this page loaded: pinning here keeps it; and the 201st pin is refused with a sentence
    await put({ pinned_agents: '' });
    await boot(1280, 900, false);
    await put({ pinned_agents: JSON.stringify([{ team: pins[0].team, id: F }]) }); // "the other browser"
    await menuText(D, false); await clickItem(D, false);
    await until(`window.__origFetch('/api/settings').then(r => r.json()).then(j => JSON.parse((j.settings || j).pinned_agents || '[]').length === 2)`, 'both pins saved');
    const both = await savedPins();
    check('16 a pin made in another browser is kept when this one pins: the saved list has both, theirs first', both.length === 2 && both[0].id === F && both[1].id === D, JSON.stringify(both));
    const full = Array.from({ length: 200 }, (_, i) => ({ team: 'other-team', id: 'filler-' + i }));
    await put({ pinned_agents: JSON.stringify(full) });
    await menuText(S, false); await clickItem(S, false);
    await until(`!!Array.from(document.querySelectorAll('#toast-host .toast')).find(t => /200 agents are pinned already/.test(t.textContent))`, 'the full-list sentence');
    const still = await savedPins();
    check('17 the 201st pin is refused with a plain sentence and the saved list is unchanged', still.length === 200 && !still.some(e => e.id === S) && !(await hasMark(S, false)), String(still.length));
  } finally {
    await guard.restore().catch(e => console.error('settings restore: ' + (e && e.message)));
    await client.close();
  }
  const f = results.filter(v => v === 'FAIL').length; console.log(`\n${results.length - f}/${results.length} checks passed`); process.exit(f ? 1 : 0);
}
run().catch(e => { console.error('HARNESS ERROR:', e); process.exit(2); });
