// The agent sidebar redesign (#22105, the Operator's approved mock v2, coral://artifacts/b850453a0a8df5b5da17ce745b1343f667baa48f558a16ace42a8e954d020e9c): one row shape (a state mark,
// the name, the task line with #N as the one link, the time that a hover swaps for "⋯"), quiet group headings and team line, "queued" as a grey tag, archived agents not in the sidebar (task #23868).
// The mock's roster and words, at 1280 and 390, light and dark. Run against an isolated dev server on the harness's stand-in agents.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { framesJs } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const { setTheme } = require('./helpers/contrast');
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

 const shots = process.env.CORAL_SCREENSHOT_DIR;
 const T = (id, title, status = 'in_progress') => ({ id, title, status });
 // name, task, state (work | idle | need | sleep), staleness seconds
 const ROSTER = [
  ['Orchestrator', null, 'work', 20], ['Frontend Dev', T(412, 'Guest checkout: address form'), 'idle', 540], ['Designer', T(413, 'One-page layout at 390, with the address step folded in'), 'work', 10],
  ['Writer', T(408, 'Copy for the guest path: first-time buyer words'), 'work', 15], ['QA', T(409, 'Test plan: 12 checks for the one-page checkout'), 'need', 480],
  ['Frontend Dev 2', T(414, 'Payment step: saved cards', 'pending'), 'idle', 5], ['Backend Dev', T(415, 'Order confirmation email', 'pending'), 'work', 8], ['Frontend Dev 3', T(431, 'Spring sale: banner for the first send'), 'work', 12],
  ['Reviewer', null, 'idle', 480], ['Data Analyst', null, 'idle', 780], ['Copy Editor', null, 'sleep', 240], ['Terminal 2', null, 'idle', 86400], // a plain terminal never sleeps (task #25710): asleep, its shell would be gone, a row with Restart and Remove that is counted like any gone agent
 ];
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  for (const [width, mobile, listId] of [[1280, false, 'live-sessions-list'], [1024, false, 'live-sessions-list'], [390, true, 'mobile-agent-list']]) {
   await Emulation.setDeviceMetricsOverride({ width, height: 1000, deviceScaleFactor: 1, mobile });
   await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
   await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
   await ev(`localStorage.clear(); localStorage.setItem('coral-group-team','true'); localStorage.setItem('coral-group-task','true'); true`);
   await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
   const scene = () => ev(`(() => {
    T.state.liveSessions = []; window.__m.agents = {};
    const R = ${JSON.stringify(ROSTER)}, by = Object.fromEntries(R.map(r => [r[0], r]));
    const base = window.__m.entry.__base || window.__m.entry, answer = a => { const r = by[a.name], e = base.call(window.__m, a); if (!r) return e; return { ...e, board_task: r[1], working: r[2] === 'work', waiting_for_input: r[2] === 'need', waiting_kind: r[2] === 'need' ? 'question' : undefined, staleness_seconds: r[3] }; };
    answer.__base = base; window.__m.entry = answer;
    for (const [name, , st] of R) window.__m.add(name, 'P', 2, { sleeping: st === 'sleep', board_project: 'shop-site', display_name: name, board_is_orchestrator: name === 'Orchestrator', agent_type: name.startsWith('Terminal') ? 'terminal' : 'claude' });
    for (const name of ['Old Dev', 'Old QA', 'Old Writer']) window.__m.add(name, 'P', 1, { archived: true, board_project: 'shop-site', display_name: name, board_is_orchestrator: false });
    T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
   await scene(); await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
   const root = `#${listId}`;
   if (!mobile) { // Desktop defaults to Teams (#27886): open shop-site and its Sleeping fold so all 12 rows are rendered.
    await waitFor(`!!document.querySelector('${root} .desktop-team-fold[data-team="shop-site"]')`, `${width}: shop-site team row`);
    await ev(`(() => { const f = document.querySelector('${root} .desktop-team-fold[data-team="shop-site"][aria-expanded="false"]'); if (f) f.click(); const s = document.querySelector('${root} .sleeping-summary-row > button[aria-expanded="false"]'); if (s) s.click(); document.activeElement?.blur(); return true; })()`);
   }
   await waitFor(`document.querySelectorAll('${root} .session-group-item').length === 12`, `${width}: every agent is a row (no fold)`);
   await waitFor(`!!document.querySelector('${root} .desktop-team-row .pt-needs-inline')`, `${width}: the team line's Needs you count, which redraws the list when it lands (task #28567: it brings no Needs you group into the team)`);
   const R = n => `[...document.querySelectorAll('${root} .session-group-item')].find(r => r.querySelector('.session-label').textContent.trim() === '${n}')`;
   // 1. one mark, four meanings, named
   const marks = await ev(`Object.fromEntries(['Designer','Frontend Dev','QA','Copy Editor'].map(n => { const d = [...document.querySelectorAll('${root} .session-group-item')].find(r => r.querySelector('.session-label').textContent.trim() === n).querySelector('.session-dot'); return [n, [d.getAttribute('aria-label'), d.getClientRects().length > 0]]; }))`);
   assert.deepEqual(marks, { Designer: ['Working', true], 'Frontend Dev': ['Awake, waiting', true], QA: ['Needs you', true], 'Copy Editor': ['Asleep', true] }, `${width}: the four marks ` + JSON.stringify(marks));
   // 2. the task line: #N is the one link, the title is not; no state pill in a row
   const tline = await ev(`(() => { const t = ${R('Frontend Dev')}.querySelector('.session-task-line'), a = t.querySelector('.task-id-link'); return { text: t.textContent, link: a && a.textContent, role: a && a.getAttribute('role'), links: t.querySelectorAll('[role=link], a').length, pills: document.querySelectorAll('${root} .session-group-item .session-state-pill').length }; })()`);
   assert.deepEqual(tline, { text: '#412Guest checkout: address form', link: '#412', role: 'link', links: 1, pills: 0 }, `${width}: the task line ` + JSON.stringify(tline));
   // #27972: Backend Dev is working with a task still pending; the live state wins.
   assert.equal(await ev(`!!${R('Backend Dev')}.querySelector('.status-queued')`), false, `${width}: a working agent is not labelled queued`);
   // 3. queued: a tag at the right, after the name's spacer and before the time; on the phone's card (the cards the Operator approved in task #24650, built in task #24652)
   // it is a tag at the end of the task line, the name row's one hidden (phone_agents_cards_browser checks the card the same way)
   if (!mobile) assert.equal(await ev(`(() => { const r = ${R('Frontend Dev 2')}, q = r.querySelector('.status-queued'), t = r.querySelector('.session-time'); return q.textContent + ':' + (q.getBoundingClientRect().right <= t.getBoundingClientRect().left) + ':' + (q.getBoundingClientRect().left > r.querySelector('.session-label').getBoundingClientRect().right); })()`), 'queued:true:true', `${width}: "queued" sits at the right, before the time`);
   else assert.equal(await ev(`(() => { const r = ${R('Frontend Dev 2')}, shown = [...r.querySelectorAll('.status-queued')].filter(e => e.getClientRects().length), q = shown[0], line = r.querySelector('.session-task-line'), a = line.querySelector('.task-id-link'), qr = q && q.getBoundingClientRect(), rr = r.getBoundingClientRect();
       lr = line.getBoundingClientRect();
       return shown.length + ':' + (q && q.textContent) + ':' + !!(q && Math.abs(qr.top - lr.top) < 4) + ':' + !!(q && qr.left >= lr.right - 1 && qr.left >= a.getBoundingClientRect().right) + ':' + !!(q && qr.right <= rr.right); })()`), '1:queued:true:true:true', `${width}: "queued" is one tag at the end of the card's task line (after its #N) and inside the card`);
   // 4. headings like the other pages, the team line quiet, no Archived fold (task #23868), Group by names the grouping
   assert.deepEqual(await ev(`[...document.querySelectorAll('${root} .status-sub')].map(h => h.querySelector('.status-name').textContent + ' ' + h.querySelector('.session-group-count').textContent)`), ['On a task 7', 'No task 2', 'Sleeping 1', 'Terminals 1'], `${width}: the headings (QA, who waits on a question, stays under On a task: no Needs you group inside a team, task #28567; a heading counts the agents awake, task #22328; desktop Teams folds asleep agents behind Sleeping N; the awake terminal is its own Terminals group, last, task #27669)`);
   assert.deepEqual(await ev(`(() => { const h = document.querySelector('${root} .desktop-team-row'); return [h.querySelector('.desktop-team-count').textContent, !!h.querySelector('.team-group-icon, .team-health-btn')]; })()`), ['11', false], `${width}: the team line is its name and count (its agents awake: 12 less the 1 asleep, task #22328)`);
   assert.equal(await ev(`!!document.querySelector('${root} .archived-summary-row')`), false, `${width}: no Archived fold in the sidebar (task #23868: the Inbox lists them)`);
   if (!mobile) { // the search hint is never cut mid-word: "Search" where "Search agents" would not fit (task #22155, 1024: "Search ager"); since Group and filter is an icon (task #22208) the box has room for the whole hint at 1024 too; the box keeps its full name for a screen reader
    await waitFor(`(() => { const i = document.getElementById('agent-search-input'), c = document.createElement('canvas').getContext('2d'), cs = getComputedStyle(i); c.font = cs.font; return i.placeholder === 'Search agents' && c.measureText(i.placeholder).width <= i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); })()`, `${width}: the whole search hint, and it fits`);
    assert.equal(await ev(`document.getElementById('agent-search-input').getAttribute('aria-label')`), 'Search agents', `${width}: the search box keeps its name`);
   } else { // the phone's box: "Search agents and messages" was cut at 390 (task #22179, it showed "Search"); with Group and filter an icon (task #22208) the whole hint fits
    await waitFor(`!!document.querySelector('[data-on-click="phone-teams-search"]')`, '390: phone teams search button');
    await ev(`document.querySelector('[data-on-click="phone-teams-search"]').click();true`);
    await waitFor(`(() => { const i = [...document.querySelectorAll('.mobile-search-input')].find(i => i.getClientRects().length), c = document.createElement('canvas').getContext('2d'), cs = getComputedStyle(i); c.font = cs.font; return i.placeholder === 'Search agents and messages' && c.measureText(i.placeholder).width <= i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); })()`, '390: the whole search hint, and it fits');
    assert.equal(await ev(`[...document.querySelectorAll('.mobile-search-input')].find(i => i.getClientRects().length).getAttribute('aria-label')`), 'Search agents and messages', '390: the search box keeps its name');
    // Return from Search before testing a card's actual hit area, and bring
    // Writer into the viewport so elementFromPoint can hit the task link.
    await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await client.Input.dispatchKeyEvent({type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await ev(`${R('Writer')}.querySelector('.task-id-link').scrollIntoView({block:'center'});true`);
    // the #N is a 44 px tall target on touch, drawn as before (task #22179)
    const hit = await ev(`(() => { const a = ${R('Writer')}.querySelector('.task-id-link'), b = a.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2, on = dy => document.elementFromPoint(x, y + dy)?.closest('.task-id-link') === a; let tall = 0; for (let dy = -40; dy <= 40; dy++) tall += on(dy) ? 1 : 0; return { h: Math.round(b.height), tall }; })()`);
    assert.ok(hit.h <= 20 && hit.tall >= 44, '390: the #N takes a tap over at least 44 px of height; the number looks the same ' + JSON.stringify(hit));
   }
   // the names (the Operator 17:13Z, task #22179): quiet at rest (medium, not the primary ink); only an agent that needs you (QA) and the selected row are bold in the primary ink
   const ink = () => ev(`(() => { const e = document.createElement('span'); e.style.color = 'var(--text-primary)'; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; })()`);
   const nameOf = n => ev(`(() => { const c = getComputedStyle(${R(n)}.querySelector('.session-label')); return [c.fontWeight, c.color]; })()`);
   const [restW, restC] = await nameOf('Writer'), [needW, needC] = await nameOf('QA'), inkNow = await ink();
   if (!mobile) assert.ok(restW === '500' && restC !== inkNow, `${width}: a name at rest is medium and not the primary ink: ${restW} ${restC} (primary ${inkNow})`);
   else assert.deepEqual([restW, restC], ['400', inkNow], `${width}: the card's name at rest is regular in the primary ink (the cards the Operator approved in task #24650, built in task #24652)`);
   assert.deepEqual([needW, needC], ['600', inkNow], `${width}: an agent that needs you has a bold name in the primary ink`);
   { // Group and filter is an icon beside the search box (the Operator 18:31Z, task #22208): no words, the hide button's look, a 44 px target on a phone; its name says the grouping
    const gb = await ev(`(() => { const b = [...document.querySelectorAll('.sidebar-groupby-btn')].find(b => b.getClientRects().length), r = b.getBoundingClientRect(); return { text: b.innerText.trim(), name: b.getAttribute('aria-label'), title: b.title, icon: !!b.querySelector('svg path[d="M4 7h16M7 12h10M10 17h4"]'), w: Math.round(r.width), h: Math.round(r.height), border: getComputedStyle(b).borderTopColor }; })()`);
    assert.ok(gb.text === '' && gb.icon && gb.title === 'Group and filter' && /^(transparent|rgba\(0, 0, 0, 0\))$/.test(gb.border), `${width}: the button is the filter icon alone, no words, no border ${JSON.stringify(gb)}`);
    assert.equal(gb.name, mobile ? 'Group and filter' : 'Group and filter: grouped by Team, Task', `${width}: its name describes the available controls`);
    if (mobile) assert.ok(gb.w >= 44 && gb.h >= 44, `${width}: a 44 px target ${JSON.stringify(gb)}`);
   }
   // the phone's "N need you" / "N working" chips came back with the cards the Operator approved in task #24650 (built in task #24652); the sidebar has none
   assert.equal(await ev(`document.querySelectorAll('${mobile ? '' : '[data-phone-chip], '}.sidebar-header[data-header="agents"] [data-group-toggle], .mobile-list-header [data-group-toggle]').length`), 0, `${width}: no ${mobile ? '' : 'status pills and no '}expand/collapse-all (the Orchestrator's calls 2 and 3)`);
   // 5. the time and "⋯": a hover swaps them on a wide screen; a phone shows both, the ⋯ 44 by 44, rows 48 high
   const rt = n => ev(`(() => { const r = ${R(n)}, t = r.querySelector('.session-time'), k = r.querySelector('.sidebar-kebab-btn'), kr = k.getBoundingClientRect(); return { time: t.getClientRects().length > 0 && getComputedStyle(t).visibility !== 'hidden', more: k.getClientRects().length > 0 && getComputedStyle(k).visibility !== 'hidden' && getComputedStyle(k.closest('.sidebar-kebab-wrapper')).opacity !== '0', w: Math.round(kr.width), h: Math.round(kr.height), row: Math.round(r.getBoundingClientRect().height) }; })()`);
   if (mobile) {
    const a = await rt('Reviewer');
    assert.ok(a.time && a.more && a.w >= 44 && a.h >= 44 && a.row >= 48, `390: time and ⋯ on every row, 44 by 44, rows 48 high ` + JSON.stringify(a));
   } else {
    assert.deepEqual(await rt('Reviewer').then(a => [a.time, a.more]), [true, false], '1280: at rest the time, no ⋯');
    const box = await ev(`(() => { const b = ${R('Writer')}.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: box.x, y: box.y }); await ev(framesJs(2));
    assert.deepEqual(await rt('Writer').then(a => [a.time, a.more]), [false, true], '1280: a hover swaps the time for ⋯');
    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 700, y: 900 });
   }
   for (const theme of ['dark', 'light']) {
    await setTheme(ev, theme); await ev(framesJs(4));
    if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/agent-sidebar-${theme}-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
   }
   // 7. the states the design review asked to see (UI/UX on task #22105): a selected agent and a hovered row, the team line hovered, the Group by menu open
   const mouseTo = async sel => { const box = await ev(`(() => { const b = ${sel}.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: box.x, y: box.y }); return box; };
   const snap = async name => { for (const theme of ['dark', 'light']) { await setTheme(ev, theme); await ev(framesJs(4)); if (shots) fs.writeFileSync(`${shots}/agent-sidebar-${theme}-${width}-${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
   if (width === 1280) { // a click on a row selects it (on a phone it opens the agent's screen; at 1024 the open agent folds the sidebar to its rail)
    const box = await mouseTo(R('Designer'));
    for (const type of ['mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await waitFor(`!!${R('Designer')}?.classList.contains('active')`, '1280: a click selects the agent (the light tint)', 5000);
    assert.deepEqual(await nameOf('Designer'), ['600', await ink()], '1280: the selected name is bold in the primary ink (task #22179)');
    assert.deepEqual(await ev(`['Designer', 'Writer'].map(n => [...document.querySelectorAll('${root} .session-group-item')].find(r => r.querySelector('.session-label').textContent.trim() === n)).map(r => [getComputedStyle(r.querySelector('.session-task-line')).fontWeight, getComputedStyle(r.querySelector('.session-time')).fontWeight])`).then(([a, b]) => JSON.stringify(a) === JSON.stringify(b)), true, '1280: the selected row changes its tint only; its task line and time keep the regular weight');
   }
   assert.ok(!(await ev(`document.querySelector('${root}').textContent.includes('Old Dev')`)), `${width}: an archived agent is not in the sidebar`);
   if (mobile) { // scrolled to the end, the last row clears the New button
    const clear = await ev(`(() => { const rows = [...document.querySelectorAll('${root} .session-group-item')], last = rows[rows.length - 1]; let p = last.parentElement; while (p && !(p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement; (p || document.scrollingElement).scrollTop = 1e6; const fab = [...document.querySelectorAll('.phone-fab')].find(f => f.getClientRects().length); return { last: Math.round(last.getBoundingClientRect().bottom), fab: fab ? Math.round(fab.getBoundingClientRect().top) : null }; })()`);
    await ev(framesJs(2));
    assert.ok(clear.fab === null || clear.last <= clear.fab, `390: scrolled to the end, the last row is above the New button ` + JSON.stringify(clear));
   } else await mouseTo(R('Writer'));
   await snap('states');
   if (!mobile) { await mouseTo(`document.querySelector('${root} .desktop-team-row .desktop-team-line')`); await snap('team-hover'); }
   await ev(`[...document.querySelectorAll('.sidebar-groupby-btn')].find(b => b.getClientRects().length).click(); true`);
   await waitFor(`[...document.querySelectorAll('.sidebar-groupby-btn')].find(b => b.getClientRects().length).getAttribute('aria-expanded') === 'true'`, `${width}: Group by opens its menu`);
   await snap('groupby');
   // the name as the boxes change (task #22208): none ticked just "Group and filter", else the boxes ticked
   const words = () => ev(`[...document.querySelectorAll('.sidebar-groupby-btn')].filter(b => b.getClientRects().length).map(b => b.getAttribute('aria-label')).join()`);
   const tick = k => ev(`[...document.querySelectorAll('fieldset[data-group-by] input[data-box="${k}"]')].find(i => i.getClientRects().length).click(); true`);
   if (!mobile) {
   await tick('team'); await tick('task'); await ev(framesJs(2));
   assert.equal(await words(), 'Group and filter', `${width}: none ticked, the name is just Group and filter`);
   await tick('team'); await ev(framesJs(2));
   assert.equal(await words(), 'Group and filter: grouped by Team', `${width}: one ticked, its name`);
   await tick('task'); await ev(framesJs(2));
   assert.equal(await words(), 'Group and filter: grouped by Team, Task', `${width}: two ticked, both names`);
   } else {
    assert.equal(await ev(`document.querySelectorAll('#mobile-agent-list-bar fieldset[data-group-by]').length`),0,'phone grouping controls are absent');
    assert.equal(await words(),'Group and filter','phone display control names filtering without removed grouping');
   }
   { // a State filter on: the dot at the icon's top right, and the name says it (the designer's SHOULD on task #22208)
    const gbBtn = `[...document.querySelectorAll('.sidebar-groupby-btn')].find(b => b.getClientRects().length)`, setState = v => ev(`(() => { const s = [...document.querySelectorAll('[data-display-panel] select[id$="-state"]')].find(x => x.getClientRects().length); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await setState('needs_input'); await ev(`${gbBtn}.click(); true`); await ev(framesJs(3));
    const dot = await ev(`(() => { const b = ${gbBtn}, d = b.querySelector('[data-display-badge]'), br = b.getBoundingClientRect(), dr = d.getBoundingClientRect(); return { shown: !d.hidden && dr.width > 0, topRight: dr.left >= br.left + br.width / 2 && dr.top <= br.top + br.height / 2, name: b.getAttribute('aria-label') }; })()`);
    assert.ok(dot.shown && dot.topRight && dot.name === (mobile ? 'Group and filter: 1 filter on' : 'Group and filter: grouped by Team, Task, 1 filter on'), `${width}: a filter on shows the dot at the icon's top right and the name says it ${JSON.stringify(dot)}`);
    await snap('filter-dot');
    await ev(`${gbBtn}.click(); true`); await ev(framesJs(2)); await setState(''); await ev(framesJs(2));
   }
   await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
   // 6. a click on #N opens the task, never the agent (last: on a phone the task takes the screen)
   await ev(`window.__opened = []; ${R('Frontend Dev')}.querySelector('.task-id-link').click(); true`);
   assert.equal(await ev(`!!${R('Frontend Dev')}.classList.contains('active')`), false, `${width}: #N does not select the agent`);
  }
  console.log('PASS agent sidebar (#22105): four marks, #N the one link, queued at the right, the time/⋯ swap, quiet headings and team line, no Archived fold, Group by named; 1280 and 390, light and dark');
 } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
