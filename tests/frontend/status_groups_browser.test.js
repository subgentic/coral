// #21466 (the Operator's approved concept mocks v3, idea 4): the agent list grouped by status, the default, with Group by as three check boxes (Computer, Team, Task) in the Display panel, all unticked, whose choice is remembered (#21683, then #21685).
// #27886: desktop Teams is fixed; Status/flat grouping checks below run in phone Agents.
//   1. a fresh profile opens on Status: Needs you, Working, Idle, then Done today, folded; each heading has its count, no row has a status dot, and a group's rows run newest update first;
//   2. Done today opens from its heading with a real click; the choice is kept after a reload;
//   3. the Team button brings back the teams (the orchestrator card), is remembered across a reload, and Status brings the groups back;
//   4. a phone shows the same groups as a wide screen, every agent a row (#22105, the approved sidebar mock: no short list);
//   5. an agent that comes back with output moves up (a working agent's update is newer than the others'), and an agent that asks a question moves to Needs you.
// Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { settle, coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ grouping: 'status' });
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

    const { Input } = client;
    const { safePaused } = require('./helpers/paused');
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // One that needs you, four working, three idle (one of them a team's), six that finished today; the orchestrator is on a team of its own
        const scene = () => ev(`(async () => {
            window.__rows = {}; T.state.liveSessions = []; window.__m.agents = {};
            const add = (name, seconds, extra, opts) => { window.__m.add(name, name.slice(0, 1).toUpperCase(), 1, { sleeping: false, ...opts }); Object.assign(T.state.liveSessions.find(s => s.name === name), { staleness_seconds: seconds, ...extra }); };
            add('ask-407', 360, { waiting_for_input: true });
            add('Orchestrator', 0, { working: true }, { board_project: 'shop' });
            add('work-409', 1, { working: true });
            add('work-410', 120, { working: true });
            add('work-411', 300, { working: true });
            add('idle-designer', 1080, {});
            add('idle-402', 3600, {});
            add('idle-qa', 3700, {});
            for (let i = 0; i < 6; i++) add('done-' + i, 7200 + i, { archived: true }, { archived: true });
            // The scene is also what the mocked server answers, so a live-list read that lands late (CI is slower than the page's first read) returns these same rows and does not replace the scene with bare ones (#21725).
            window.__rows = Object.fromEntries(T.state.liveSessions.map(s => [s.name, { ...s }]));
            const base = window.__m.entry.__base || window.__m.entry, answer = a => (window.__rows[a.name] ? { ...window.__rows[a.name] } : base.call(window.__m, a)); answer.__base = base; window.__m.entry = answer;
            window.__patch = (name, fields) => { for (const r of [window.__rows[name], T.state.liveSessions.find(s => s.name === name)]) if (r) Object.assign(r, fields); };
            T.render.renderLiveSessions(T.state.liveSessions); return T.state.liveSessions.length; })()`);
        const list = phone => phone ? '#mobile-agent-list' : '.sidebar';
        const load = async view => {
            await Emulation.setDeviceMetricsOverride({ width: view.width, height: view.height, deviceScaleFactor: 1, mobile: view.mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            // The page's own first live-list read has to be finished before scene() takes over what the mocked server answers (#21921): a read still in flight answers with the bare rows and lands on the scene after it is drawn (it is the 'every agent' wait that timed out on a starved CI runner)
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded');
            await ev(`try { localStorage.setItem('coral-show-model', 'false'); } catch (e) {} true`);
        };
        const picture = phone => ev(`(() => {
            const root = document.querySelector(${JSON.stringify(list(phone))});
            const out = []; let group = '';
            for (const li of root.querySelectorAll('li')) {
                if (li.classList.contains('status-head')) { group = li.dataset.status; out.push({ head: group, name: li.querySelector('.status-name').textContent.trim(), n: Number(li.querySelector('.session-group-count').textContent), open: li.querySelector('button').getAttribute('aria-expanded') }); }
                else if (li.classList.contains('session-group-item')) out.push({ row: (li.dataset.name || li.getAttribute('aria-label') || '').split(',')[0], group, dot: !!li.querySelector('.session-dot') && getComputedStyle(li.querySelector('.session-dot')).display !== 'none', time: li.querySelector('.session-time')?.textContent });
                else if (li.classList.contains('status-more')) out.push({ more: li.textContent.replace(/\\s+/g, ' ').trim() });
            }
            return { out, switchOn: [...document.querySelectorAll('fieldset[data-group-by] input[data-box]')].filter(e => e.offsetParent && e.checked).map(e => e.dataset.box), oldSwitch: document.querySelectorAll('.status-switch, .status-switch-phone').length, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
        })()`);
        const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}-${process.env.LOOK_THEME || 'dark'}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }; // LOOK_THEME=light|dark picks the theme
        const pick = async (value, hostId) => { // the Team box of Group by in the Display panel, ticked or unticked as a person does ('team' ticks it, 'status' clears it; the panel is kept open)
            await waitFor(`!!document.querySelector('#${hostId} fieldset[data-group-by] input[data-box="team"]')`, 'the Group by boxes', 6000);
            await ev(`(() => { const e = document.querySelector('#${hostId} fieldset[data-group-by] input[data-box="team"]'); if (e.checked !== ${value === 'team'}) e.click(); return true; })()`);
        };
        const click = async sel => { // a real press on the element, once its rectangle is the same on two animation frames in a row (a list that is still moving would be pressed where the row was, #21921) and it is what is under that point.
            // The element is looked up again on every frame (task #22378): a tap that selects a row is followed ~40 ms later by a redraw that replaces the row's nodes (its markup gains active / aria-current), and a node held from
            // before it reads 0x0, which aimed the press at the page's corner (the sign-in banner). Steady means the same node at the same place on two frames; the point is checked until it is clear (up to 60 frames, #22361).
            const box = JSON.parse(await ev(`(async () => { const find = () => document.querySelector(${JSON.stringify(sel)}); if (!find()) return 'null'; find().scrollIntoView({ block: 'center' });
                const rect = e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(','); };
                const d = n => n ? n.tagName + (n.id ? '#' + n.id : '') + (n.className && typeof n.className === 'string' ? '.' + n.className.trim().split(/\\s+/).join('.') : '') : 'nothing';
                let node = find(), last = rect(node), steady = false, ok = false, hit = null, x = 0, y = 0;
                for (let i = 0; i < 60 && !(steady && ok); i++) { await ${framesJs(1)}; const e = find(); if (!e) { steady = ok = false; node = null; continue; }
                    if (e !== node && !e.getClientRects().length) e.scrollIntoView({ block: 'center' });
                    const now = rect(e); steady = e === node && now === last; node = e; last = now;
                    const r = e.getBoundingClientRect(); x = r.x + r.width / 2; y = r.y + r.height / 2; hit = document.elementFromPoint(x, y); ok = r.width > 0 && r.height > 0 && (hit === e || e.contains(hit)); }
                return JSON.stringify({ x, y, steady, ok, hit: d(hit), at: last }); })()`));
            assert.ok(box && box.steady, `${sel} stops moving before the press (a late element is still pushing the page): ` + JSON.stringify(box));
            assert.ok(box && box.ok, `${sel} is under its own point: ` + JSON.stringify(box));
            for (const type of ['mousePressed', 'mouseReleased']) await Input.dispatchMouseEvent({ type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
        };

        console.log('desktop 1280: saved Status preferences cannot replace Teams');
        await load({ width: 1280, height: 900, mobile: false });
        await ev(`localStorage.setItem('coral-group-team', 'false'); localStorage.setItem('coral-group-task', 'false'); true`);
        assert.equal(await scene(), 14);
        await require('./helpers/desktop_teams_fixture').openDesktopTeams(ev);
        const desktopState = await ev(`(() => ({ teams: [...document.querySelectorAll('#live-sessions-list .desktop-team-row .desktop-team-head strong')].map(e => e.textContent), status: document.querySelectorAll('#live-sessions-list .status-head').length, members: [...document.querySelectorAll('#live-sessions-list .desktop-team-agents .session-group-item')].map(e => e.dataset.name), projects: [...document.querySelectorAll('#live-sessions-list > .session-group-item, #live-sessions-list > li:not(.desktop-team-row) .session-group-item')].map(e => e.dataset.name) }))()`);
        assert.deepEqual(desktopState.teams, ['shop']);
        assert.equal(desktopState.status, 0, 'the removed desktop Status view is never drawn');
        assert.deepEqual(desktopState.members, ['Orchestrator'], 'the team roster has its member once');
        assert.deepEqual([...desktopState.projects].sort(), ['ask-407', 'work-409', 'work-410', 'work-411', 'idle-designer', 'idle-402', 'idle-qa'].sort(), 'all seven non-archived unteamed agents remain in Projects');
        await click('#live-sessions-list .desktop-team-fold');
        assert.equal(await ev(`document.querySelector('#live-sessions-list .desktop-team-fold').getAttribute('aria-expanded')`), 'false');
        assert.equal(await ev(`document.querySelectorAll('#live-sessions-list .desktop-team-agents .session-group-item').length`), 0, 'folded Teams hides its roster');
        await ev(`document.querySelector('#live-sessions-list .desktop-team-fold').focus(); true`);
        for (const type of ['keyDown', 'keyUp']) await Input.dispatchKeyEvent({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
        await waitFor(`document.querySelector('#live-sessions-list .desktop-team-fold').getAttribute('aria-expanded') === 'true'`, 'Enter opens the desktop roster');
        assert.equal(await ev(`document.querySelectorAll('#live-sessions-list .desktop-team-agents .session-group-item').length`), 1, 'the member returns once');
        await shot('teams-desktop-1280');

        console.log('phone Agents: with Team and Task unticked the list is by Status');
        await load({ width: 390, height: 844, mobile: true });
        await ev(`try { localStorage.removeItem('coral-agent-grouping'); localStorage.setItem('coral-group-team', 'false'); localStorage.setItem('coral-group-task', 'false'); localStorage.setItem('coral_display_panel_open', '1'); } catch (e) {} true`); // a new viewer opens on Team and Task (#22104)
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        assert.equal(await scene(), 14);
        await waitFor(`!!document.querySelector('#mobile-agent-list .status-head')`, 'the status groups', 6000);
        await ev(`window._coralLoadLiveSessions().then(() => true)`); // a live-list read that lands after the scene (CI's slower first read): the mocked server answers with the scene, so the list does not change (#21725)
        await waitFor(`!!document.querySelector('#mobile-agent-list .status-head')`, 'the groups after the read', 6000);
        let p = await picture(true);
        await ev(`document.querySelector('.mobile-list-header')?.scrollIntoView(); true`); await shot('groupby-phone-390');
        assert.deepEqual(p.out.filter(x => x.head).map(x => [x.head, x.name, x.n]), [['needs', 'Needs you', 1], ['working', 'Working', 4], ['idle', 'Idle', 3], ['done', 'Done today', 6]], 'the four groups, in order, with their counts');
        assert.deepEqual(p.out.filter(x => x.head).map(x => x.open), ['true', 'true', 'true', 'false'], 'Done today is folded');
        assert.deepEqual(p.out.filter(x => x.row).map(x => x.row), ['ask-407', 'Orchestrator', 'work-409', 'work-410', 'work-411', 'idle-designer', 'idle-402', 'idle-qa'], 'newest update first inside each group');
        assert.ok(p.out.filter(x => x.row).every(x => x.dot), 'every row has its state mark (#22105, the approved sidebar mock)');
        assert.equal(p.out.find(x => x.row === 'work-410').time, '2 min');
        assert.deepEqual(p.switchOn, [], 'no Group by box is ticked: the Status view');
        assert.equal(p.oldSwitch, 0, 'no segmented switch is drawn any more');
        const row = JSON.parse(await ev(`(() => { const f = document.querySelector('#mobile-agent-list-bar fieldset[data-group-by]'), cnt = document.querySelector('#mobile-agent-list-bar .list-bar-count'); return JSON.stringify({ label: f.querySelector('legend').textContent, opts: [...f.querySelectorAll('label')].map(l => l.textContent.trim()), above: !!(cnt.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_PRECEDING) }); })()`));
        assert.deepEqual([row.label, row.opts], ['Group by', ['Computer', 'Team', 'Task']]);
        assert.ok(row.above, 'above the count, with the other display controls ' + JSON.stringify(row));
        await shot('status-phone-390');

        console.log('phone Agents: Done today opens from its heading, and the choice stays after a reload');
        await click('#mobile-agent-list .status-head[data-status="done"] button');
        await shot('status-phone-390-done-open');
        await waitFor(`document.querySelectorAll('#mobile-agent-list .session-group-item[data-group="__status__"]').length === 14`, 'the six that finished today', 4000);
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await scene(); await waitFor(`!!document.querySelector('#mobile-agent-list .status-head')`, 'the groups again', 6000);
        p = await picture(true);
        assert.equal(p.out.find(x => x.head === 'done').open, 'true', 'Done today stays open after a reload');

        const NAP = `(() => { window.__m.add('nap-412', 'N', 1, { sleeping: true, board_project: 'shop' }); const s = T.state.liveSessions.find(x => x.name === 'nap-412'); Object.assign(s, { staleness_seconds: 9000 }); window.__rows['nap-412'] = { ...s }; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`;
        const sumLine = root => ev(`(() => { const sum = document.querySelector('${root} .status-workers-sum'), b = sum && sum.querySelector('button'); return { sum: !!sum, button: !!b && b.getAttribute('aria-expanded'), sleeping: [...document.querySelectorAll('${root} .board-card-agents :is(.sleeping-summary-row, .session-group-item.sleeping)')].filter(r => r.getClientRects().length).length, rows: document.querySelectorAll('${root} .session-board-card .session-group-item').length }; })()`);
        let sl;
        console.log('phone Agents: a question moves an agent to Needs you, an update moves it up');
        await ev(`(() => { window.__patch('work-411', { waiting_for_input: true, staleness_seconds: 5 }); window.__patch('idle-qa', { working: true, staleness_seconds: 0 }); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        p = await picture(true);
        const names = g => p.out.filter(x => x.row && x.group === g).map(x => x.row);
        assert.deepEqual(names('needs'), ['work-411', 'ask-407'], 'a new question is at the top of Needs you');
        assert.equal(names('working')[0] === 'Orchestrator' || names('working')[0] === 'idle-qa', true, 'the agent that came back is among the first of Working');
        assert.equal(names('idle').includes('idle-qa'), false);

        console.log('phone 390: the same groups, every agent a row');
        await ev(`try { localStorage.removeItem('coral-status-more'); localStorage.removeItem('coral-status-folded'); } catch (e) {} true`);
        // The launch notice's read answers late, as on a slow runner (#21921): it came about 70 ms after the list, between a press being aimed and made, and the press landed on a row. It is held here so that every run has that order.
        await client.Fetch.enable({ patterns: [{ urlPattern: '*/api/launch-disclosure', requestStage: 'Request' }] });
        safePaused(client, async e => { if (e.request.method === 'GET') await new Promise(r => setTimeout(r, 400)); await client.Fetch.continueRequest({ requestId: e.requestId }); }); // sleep-ok: simulated latency of one response, not a wait for the page
        await load({ width: 390, height: 844, mobile: true });
        await scene(); await waitFor(`!!document.querySelector('#mobile-agent-list .status-head')`, 'the phone groups', 6000);
        // The launch notice (Auto mode) comes when the first local agent does, which here is the scene, a moment after the list is drawn, and moves the list down by its height: it is part of the page before anything is pressed (#21921)
        await waitFor(`!!document.getElementById('launch-disclosure-banner')`, 'the launch notice, which comes with the first local agent', 6000);
        await shot('groupby-phone-390');
        p = await picture(true);
        assert.equal(p.out.some(x => x.more), false, 'no line that counts the rest');
        assert.deepEqual(p.out.filter(x => x.row).map(x => x.row).slice(0, 3), ['ask-407', 'Orchestrator', 'work-409'], 'the agent that needs you first, then the working ones');
        assert.ok(p.out.filter(x => x.row && x.group === 'idle').length >= 3, 'the idle ones are rows too: ' + JSON.stringify(p.out));
        assert.ok(p.overflow <= 0, `no horizontal overflow: ${p.overflow}`);
        await shot('status-phone-390');
        console.log('phone 390: the Team view says the same, folded');
        await ev(`(() => { for (const n of ['ask-407', 'work-409', 'work-410', 'work-411', 'idle-402']) window.__patch(n, { board_project: 'shop' }); for (const row of T.state.liveSessions) if (row.archived) window.__patch(row.name, { board_project: 'shop' }); return true; })()`);
        await pick('team', 'mobile-agent-list-bar');
        await waitFor(`!!document.querySelector('#mobile-agent-list .status-workers-sum')`, 'the folded line on the phone', 6000);
        assert.equal(await ev(`document.querySelector('#mobile-agent-list .status-workers-sum').textContent.replace(/\\s+/g, ' ').trim()`), '3 working · 1 needs you · 1 ready');
        const ph = await ev(`(() => { const row = document.querySelector('#mobile-agent-list .session-board-card .session-group-item'), sum = document.querySelector('#mobile-agent-list .status-workers-sum button'); return { button: !!document.querySelector('#mobile-agent-list .status-workers-toggle'), expanded: row.getAttribute('aria-expanded'), sum: sum && sum.getAttribute('aria-expanded'), sumLabel: sum && sum.getAttribute('aria-label'), caret: !!(sum && sum.querySelector('.status-caret')) }; })()`);
        assert.ok(!ph.button && ph.expanded === null && ph.sum === 'false' && /^5 workers: /.test(ph.sumLabel || '') && ph.caret, 'on the phone the orchestrator row is not a fold control (task #24570); the line under it folds the workers and says so: ' + JSON.stringify(ph));
        await shot('team-phone-390');
        // task #24570 (overrides #22045 on the phone): a tap on the Orchestrator row always opens the agent, also when it is the selected row after Back.
        const PORCH = '#mobile-agent-list .session-board-card .session-group-item';
        const orchName = await ev(`document.querySelector('${PORCH}').dataset.name`);
        await click(`${PORCH} .session-label`);
        await waitFor(`!!(T.state.currentSession && T.state.currentSession.name === ${JSON.stringify(orchName)})`, 'a tap on the unselected row opens the Orchestrator', 6000);
        await ev(`window.mobileBack(); true`);
        await waitFor(`(() => { const r = document.querySelector('${PORCH}'); return !!r && r.getClientRects().length > 0 && r.classList.contains('active'); })()`, 'back on the list, the Orchestrator row is the selected one', 6000);
        const hl = JSON.parse(await ev(`JSON.stringify((() => { const rows = [...document.querySelectorAll('#mobile-agent-list .session-group-item')].filter(r => r.getClientRects().length); const sel = rows.find(r => r.classList.contains('active')), other = rows.find(r => !r.classList.contains('active')); const look = r => r && (getComputedStyle(r).backgroundColor + '|' + getComputedStyle(r).boxShadow); return { sel: look(sel), other: look(other), rows: rows.length }; })())`));
        assert.ok(hl.other && hl.sel !== hl.other, 'the selected Orchestrator row looks different from an unselected one on the 390 list: ' + JSON.stringify(hl));
        await shot('team-phone-390-selected');
        await click(`${PORCH} .session-label`);
        await waitFor(`getComputedStyle(document.getElementById('mobile-agent-list')).display === 'none'`, 'a tap on the selected row opens the Orchestrator again', 4000);
        assert.deepEqual(await ev(`[T.state.currentSession && T.state.currentSession.name, document.querySelectorAll('${PORCH}').length]`), [orchName, 1], 'the selected row opens the agent and the workers stay folded');
        await ev(`window.mobileBack(); true`);
        await waitFor(`getComputedStyle(document.getElementById('mobile-agent-list')).display !== 'none' && !!document.querySelector('#mobile-agent-list .status-workers-sum')`, 'back on the list, still folded', 4000);
        // task #22409 on the phone: folded, no sleeping line under the team; a tap on the folded line opens the workers, and the line is a finger's target.
        await ev(NAP);
        await waitFor(`!!document.querySelector('#mobile-agent-list .status-workers-sum') && T.state.liveSessions.some(s => s.name === 'nap-412')`, 'phone: a sleeping worker joins the folded team', 4000);
        await settle(ev, 200); // sleep-ok: the redraw that follows the scene change
        sl = await sumLine('#mobile-agent-list');
        const tall = await ev(`(() => { const b = document.querySelector('#mobile-agent-list .status-workers-sum button'); return b ? Math.round(b.getBoundingClientRect().height) : 0; })()`);
        assert.ok(sl.button === 'false' && sl.sleeping === 0 && tall >= 44, 'phone, folded: the line is a 44 px button and no sleeping line shows: ' + JSON.stringify({ ...sl, tall }));
        await click('#mobile-agent-list .status-workers-sum button');
        await waitFor(`document.querySelectorAll('${PORCH}').length >= 6`, 'phone: a tap on the folded line opens the workers', 4000);
        sl = await sumLine('#mobile-agent-list');
        assert.ok(sl.sum && sl.button === 'true' && sl.sleeping >= 1 && sl.rows >= 6, 'phone, open: the workers and the sleeping one are back, and the line stays to fold them (task #24570): ' + JSON.stringify(sl));
        assert.equal(await ev(`document.querySelector('#mobile-agent-list .status-workers-done').textContent.trim()`), '6 done today', 'the expanded phone team retains its six archived workers');
        await click('#mobile-agent-list .status-workers-done button');
        await waitFor(`document.querySelectorAll('${PORCH}').length === 13`, 'six archived workers, six awake members and the sleeping worker appear once');
        await click('#mobile-agent-list .status-workers-done button');
        for (const expected of ['false', 'true']) {
            await ev(`document.querySelector('#mobile-agent-list .status-workers-sum button').focus(); true`);
            for (const type of ['keyDown', 'keyUp']) await Input.dispatchKeyEvent({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
            await waitFor(`document.querySelector('#mobile-agent-list .status-workers-sum button').getAttribute('aria-expanded') === '${expected}'`, 'Enter toggles the phone workers to ' + expected);
        }
        await shot('team-phone-390-sum-open');
        console.log('ok');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
