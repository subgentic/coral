// Needs you on the shared Inbox row (goal #347, task #22404, the approved mock v4 "Unified Row Grammar"): goals, tasks, files, questions and a permission prompt use one set of slots.
// At 1280: Team (R1), Agent (R2), Status (R3) and Time (R4) line up on every row; a goal's items are rows under it, a task's items under the task (30 px a level); a hover puts the actions
// over Status and Time only: no row moves by a pixel, and Team and Agent stay where they are and stay clickable. Show tasks reads the tasks the rows name in ONE request after the first
// paint, keeps them between draws, and Off draws no task rows and asks nothing. At 390: the title beside ⋯ or ▾, and one strip under the lines, the time at its end, no sideways scroll.
// The prompts sit under their goal and the goal's head carries no task progress (the Orchestrator's decisions A-C on task #22404). Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { swapTheme } = require('./helpers/theme');
const team = 'row-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const { Input } = client;
    const shot = require('./helpers/scene_shots')(Page);
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-group-review-goal'); localStorage.removeItem('coral-inbox-needs-filters'); localStorage.removeItem('coral-inbox-needs-tasks');` });
        let goals = null;
        for (const [w, h, mobile] of [[1280, 1300, false], [390, 2400, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!goals) { // three goals with their drivers, as the mock: Active, Blocked, Active
                for (const who of ['Orchestrator', 'Release Pilot', 'UI Dev', 'API Builder']) assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'${who}',job_title:'${who}'})}).then(r=>r.status)`), 200);
                goals = {};
                for (const [k, title, driver, state] of [['a', 'Checkout flow refresh for Q4 launch', 'Orchestrator', 'active'], ['b', 'Usage alerts and billing webhooks', 'Release Pilot', 'blocked'], ['c', 'Offline draft sync for mobile app', 'Orchestrator', 'active']]) {
                    goals[k] = await ev(`fetch('/api/board/${team}/goals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Operator',title:${JSON.stringify(title)},outcome:'x',done_when:'y',driver:'${driver}'})}).then(r=>r.json()).then(g=>g.id)`);
                    assert.ok(Number(goals[k]) > 0, `goal ${k} created`);
                    if (state === 'blocked') assert.equal(await ev(`fetch('/api/board/${team}/goals/${goals[k]}',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Operator',state:'blocked',blocked_on:'the staging keys'})}).then(r=>r.status)`), 200, `goal ${k} blocked`);
                }
            }
            const G = goals;
            await ev(`(() => { const hex = n => n.toString(16).padStart(64, '0'), ago = m => new Date(Date.now() - m * 60000).toISOString();
                const file = (n, name, m, goal, title, task, taskTitle, who, q) => ({ id: hex(n), name, media_type: /png$/.test(name) ? 'image/png' : /html$/.test(name) ? 'text/html' : 'text/markdown', size: 30, created_at: ago(m), task_id: task, task_title: taskTitle, source: 'upload', available: true, produced_by: who, tags: ['for review'], question: q, uri: 'coral://artifacts/' + hex(n), goal_id: goal, goal_title: title, version: n === 1 ? 3 : n === 3 ? 2 : 1 });
                const items = [file(1, 'checkout-mock-v3.html', 22, ${G.a}, 'Checkout flow refresh for Q4 launch', 412, 'Cart summary responsive layout', 'UI Dev', 'Updated cart totals bar at 390px and dark contrast tokens. OK to ship?'),
                    file(2, 'empty-cart-copy.md', 60, ${G.a}, 'Checkout flow refresh for Q4 launch', 418, 'Copy pass for empty cart screen', 'Designer', 'Do you approve the three short empty-state variants?'),
                    file(3, 'sync-conflict-diagram.png', 42, ${G.c}, 'Offline draft sync for mobile app', 421, 'Conflict resolver for offline edits', 'API Builder', 'Check the three-way merge branch before API Builder wires it.')];
                const R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const TASKS = { 412: ['Cart summary responsive layout', 'review_pending', 'UI Dev', ${G.a}], 418: ['Copy pass for empty cart screen', 'completed', 'Designer', ${G.a}], 389: ['Rotate webhook signing key schedule', 'in_progress', 'Release Pilot', ${G.b}], 421: ['Conflict resolver for offline edits', 'in_progress', 'API Builder', ${G.c}] };
                window.__taskReads = [];
                window.fetch = (url, opts = {}) => { const pageURL = new URL(String(url), location.href);
                    if (pageURL.pathname === '/api/board/tasks' && pageURL.searchParams.has('id')) { window.__taskReads.push(pageURL.search); const ids = pageURL.searchParams.get('id').split(',').map(Number); return json({ tasks: ids.filter(i => TASKS[i]).map(i => ({ id: i, title: TASKS[i][0], status: TASKS[i][1], assigned_to: TASKS[i][2], goal_id: TASKS[i][3], board_id: '${team}' })) }); }
                    if (pageURL.pathname === '/api/team-artifacts') { const page = window.__reviewFixturePage(pageURL, location.href, { '${team}': items }); if (page) return json(page); }
                    if (pageURL.pathname === '/api/operator-asks') return json([
                        { board: '${team}', kind: 'ask', id: 41, asker: 'Orchestrator', text: 'Keep guest checkout enabled on the new mobile drawer?\\nAnalytics from the staging run show 38% of mobile shoppers check out without an account.', at: ago(14), goal_id: ${G.a}, goal_title: 'Checkout flow refresh for Q4 launch', task_id: 412, task_title: 'Cart summary responsive layout' },
                        { board: '${team}', kind: 'ask', id: 42, asker: 'Release Pilot', text: 'Which staging region should run the nightly webhook load test?\\nBoth staging-eu and staging-us have identical synthetic traffic fixtures ready.', at: ago(48), goal_id: ${G.b}, goal_title: 'Usage alerts and billing webhooks', task_id: 389, task_title: 'Rotate webhook signing key schedule' }]);
                    const u = window.__reviewFixtureURL(String(url), location.origin); if (u.pathname === '/api/board/${team}/artifacts' && (opts.method || 'GET') === 'GET') return json({ project: '${team}', artifacts: items, has_more: false });
                    return R(url, opts); }; return true; })()`);
            const AGENT = { name: 'rp', session_id: '00000001-0000-4000-8000-0000000000bb', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Release Pilot', working_directory: '/repo/rp', waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run: npm run migrate -- --dry-run --region staging-eu', waiting_since: new Date(Date.now() - 360000).toISOString(), board_project: team, board_subscriber: 'Release Pilot', board_task: { id: 389, status: 'in_progress', goal_id: G.b, goal_title: 'Usage alerts and billing webhooks', title: 'Rotate webhook signing key schedule', board: team }, sleeping: false };
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); const m = await import(${S} + 'inbox_tab.js'); state.liveSessions = [${JSON.stringify(AGENT)}]; m.updateInboxTab(); window.switchNavTab('hub-inbox'); await m.selectInboxTab('needs'); return true; })()`);
            await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-group-head.nl-goal').length === 3 && document.querySelectorAll('${T} .nl-row').length === 6`, `${at}three goals and six items`, 20000);
            await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`);
            await waitFor(`document.querySelectorAll('${T} .nl-task').length === 4`, `${at}the four tasks the rows name, read after the first paint`, 10000).catch(async e => { console.error('task reads', await ev(`JSON.stringify([window.__taskReads, document.querySelectorAll('${T} .nl-task').length, [...document.querySelectorAll('${T} .nl-row')].map(r => r.dataset.depth + ' ' + r.textContent.slice(0, 60))])`)); throw e; });
            await waitFor(`[...document.querySelectorAll('${T} .nl-group-head.nl-goal .ir-status')].every(s => s.textContent.trim())`, `${at}each goal's state`, 15000); await ev(framesJs(6));
            if (w === 1280) assert.equal(await ev(`window.__taskReads.length`), 1, `${at}one request for every task the rows name ` + JSON.stringify(await ev(`window.__taskReads`)));
            const read = `(() => { const R = e => e.getBoundingClientRect(), seen = e => !!e && e.getClientRects().length > 0 && R(e).width > 0 && getComputedStyle(e).visibility !== 'hidden';
                return [...document.querySelectorAll('${T} .ir-row')].filter(seen).map(r => { const q = s => r.querySelector(':scope > .ir-side > ' + s), kind = r.querySelector(':scope > .ir-kind'), pill = q('.ir-status > .ir-pill'), team = q('.ir-team'), agent = q('.ir-agent'), time = q('.ir-time'), title = r.querySelector('.ir-title'), more = q('.ir-more');
                    const hov = [...r.querySelectorAll(':scope > .ir-side > .ir-hover .btn')].filter(seen).map(R);
                    return { cls: r.className, title: title?.textContent.trim().slice(0, 30), depth: Number(r.dataset.depth || 0), top: Math.round(R(r).top), h: Math.round(R(r).height), kind: Math.round(R(kind).left), titleL: title ? Math.round(R(title).left) : null, titleR: title ? Math.round(R(title).right) : null,
                        pill: seen(pill) ? Math.round(R(pill).right) : null, status: q('.ir-status') ? [Math.round(R(q('.ir-status')).left), Math.round(R(q('.ir-status')).right)] : null, team: seen(team) ? Math.round(R(team).right) : null, teamBox: team ? [R(team).left + R(team).width / 2, R(team).top + R(team).height / 2] : null, agent: seen(agent) ? Math.round(R(agent).left + R(agent).width / 2) : null, agentH: agent ? Math.round(R(agent).height) : 0, teamH: team?.querySelector('a') ? Math.round(R(team.querySelector('a')).height) : 0,
                        time: seen(time) ? Math.round(R(time).right) : null, timeTop: seen(time) ? Math.round(R(time).top) : null, rowR: Math.round(R(r).right), rowB: Math.round(R(r).bottom), more: seen(more) ? [Math.round(R(more).left), Math.round(R(more).top), Math.round(R(more).right)] : null, hover: hov.map(b => [Math.round(b.left), Math.round(b.right)]), team2: team?.textContent.trim() || '' }; }); })()`;
            const rest = await ev(read);
            const goalsRows = rest.filter(r => /nl-group-head/.test(r.cls)), tasks = rest.filter(r => /nl-task/.test(r.cls)), items = rest.filter(r => /nl-row/.test(r.cls));
            assert.equal(await ev(`document.querySelectorAll('${T} .nl-section, ${T} .nl-subhead').length`), 0, `${at}no sections and no subheads`);
            assert.ok(goalsRows.every(g => g.team2 === team), `${at}each goal's head names its team ` + JSON.stringify(goalsRows));
            assert.ok([...tasks, ...items].every(r => !r.team2), `${at}the rows under a goal inherit its team (none of their own) ` + JSON.stringify(rest.map(r => [r.title, r.team2])));
            assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-group-head.nl-goal .nl-meta')].every(m => !/tasks done/.test(m.textContent))`), `${at}a goal's head carries no task progress in Needs you`);
            const prompt = items.find(r => /nl-permission/.test(r.cls)), goalB = goalsRows.find(g => /Usage alerts/.test(g.title)), taskOf = tasks.find(t => /389/.test(t.title));
            assert.ok(prompt && prompt.depth === 2 && prompt.top > goalB.top && prompt.top > taskOf.top, `${at}the prompt sits under its goal, under its task ` + JSON.stringify([goalB, taskOf, prompt]));
            if (!mobile) {
                const same = (vals, what) => { const v = vals.filter(x => x != null); assert.ok(v.length >= 3 && Math.max(...v) - Math.min(...v) <= 1, `${at}${what} line up on every row ` + JSON.stringify(v)); };
                same(rest.map(r => r.time), 'the times (R4) end');
                same(rest.map(r => r.pill), 'the status pills (R3) end');
                same(rest.map(r => r.agent), 'the agent circles (R2)');
                same(goalsRows.map(r => r.team), 'the goals\' teams (R1) end');
                for (const r of rest) assert.ok(r.status && r.status[1] - r.status[0] === 114 && r.status[1] <= r.time - 0, `${at}${r.title}: R3 is 114 px, then R4 ` + JSON.stringify(r));
                for (const t of tasks) assert.equal(t.kind - goalsRows[0].kind, 30, `${at}a task is one level (30 px) in ` + JSON.stringify(t));
                for (const i of items) assert.equal(i.kind - goalsRows[0].kind, 30 * i.depth, `${at}${i.title}: ${i.depth} levels in ` + JSON.stringify(i));
                for (const r of rest) assert.ok(r.titleR <= (r.team ?? r.agent ?? r.status[0]) + 1, `${at}${r.title}: its title stops before the right side ` + JSON.stringify(r));
                // a hover on each kind of row: the actions over Status and Time only, nothing moves, Team and Agent stay and stay clickable
                for (const sel of ['.nl-group-head.nl-goal', '.nl-task', '.nl-row.nl-question', '.nl-row.nl-permission', '.nl-row.nl-file']) {
                    const p = await ev(`(() => { const b = document.querySelector('${T} ${sel}').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 3), y: Math.round(b.top + 10) }; })()`);
                    await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(4));
                    const hov = await ev(read), i = hov.findIndex(r => r.top <= p.y && r.top + r.h > p.y), row = hov[i], was = rest[i];
                    assert.deepEqual(hov.map(r => [r.top, r.h, r.kind, r.titleL, r.titleR, r.team, r.agent]), rest.map(r => [r.top, r.h, r.kind, r.titleL, r.titleR, r.team, r.agent]), `${at}${sel} hovered: no row and no slot moves`);
                    assert.ok(row.hover.length >= 1 && row.pill == null && row.time == null, `${at}${sel} hovered: its actions, not its status and time ` + JSON.stringify(row));
                    const left = Math.min(...row.hover.map(b => b[0]));
                    assert.ok(left >= was.status[0] - 1 && Math.max(...row.hover.map(b => b[1]), ...(row.more ? [row.more[2]] : [])) <= was.time + 1, `${at}${sel} hovered: the actions stay over R3 + R4 ` + JSON.stringify([was.status, was.time, row.hover, row.more]));
                    if (was.agent != null) assert.ok(await ev(`(() => { const r = document.querySelectorAll('${T} .ir-row')[${i}], a = r.querySelector(':scope > .ir-side > .ir-agent'), b = a.getBoundingClientRect(), hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return a.contains(hit); })()`), `${at}${sel} hovered: the agent is still under the pointer's reach`);
                    if (was.team != null) assert.ok(await ev(`(() => { const r = document.querySelectorAll('${T} .ir-row')[${i}], t = r.querySelector(':scope > .ir-side > .ir-team a, :scope > .ir-side > .ir-team button'), b = t.getBoundingClientRect(), hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return t.contains(hit); })()`), `${at}${sel} hovered: the team link is still clickable`);
                }
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: h - 1 }); await ev(framesJs(4));
                // the list drawn again (a poll): the tasks come from the cache, no second request
                await ev(`import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return true; })`); await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`); await ev(framesJs(10));
                assert.equal(await ev(`document.querySelectorAll('${T} .nl-task').length`), 4, `${at}after a redraw the task rows are still there`);
                assert.equal(await ev(`window.__taskReads.length`), 1, `${at}a redraw within the minute asks nothing`);
            } else {
                for (const r of rest) {
                    assert.ok(r.time != null && r.rowR - r.time <= 14 && r.timeTop > r.top + 16, `${at}${r.title}: the time ends the strip under the lines ` + JSON.stringify(r));
                    if (r.more) assert.ok(r.titleR <= r.more[0] + 4, `${at}${r.title}: the title stops before its ⋯ ` + JSON.stringify(r));
                    if (r.agent != null) assert.ok(r.agentH >= 44, `${at}${r.title}: the agent is a 44 px tap target ` + JSON.stringify(r));
                    if (r.team != null) assert.ok(r.teamH >= 44, `${at}${r.title}: the team is a 44 px tap target ` + JSON.stringify(r));
                }
                assert.ok(await ev(`(() => { const ms = document.getElementById('main-stage'); return ms.scrollWidth <= ms.clientWidth; })()`), `${at}no sideways scroll`);
            }
            for (const theme of ['dark', 'light']) { await swapTheme(ev, theme); await waitFor(`document.getAnimations().every(a => a.playState !== 'running')`, 'drawn', 5000); await shot(`needs-shared-row-${w}-${theme}`); } await swapTheme(ev, 'light');
            if (!mobile) { // Show tasks Off: no task rows, each item one level in with its task named on its line; nothing is asked
                const before = await ev(`window.__taskReads.length`);
                await ev(`(() => { const b = document.querySelector('.nl-show-tasks > button'); b.click(); return true; })()`);
                await waitFor(`[...document.querySelectorAll('[role=menuitem], .menu-item')].some(b => b.textContent.trim() === 'Off' && b.getClientRects().length)`, `${at}the Show tasks menu`, 5000);
                await ev(`[...document.querySelectorAll('[role=menuitem], .menu-item')].find(b => b.textContent.trim() === 'Off' && b.getClientRects().length).click(); true`);
                await waitFor(`!document.querySelector('${T} .nl-task') && document.querySelectorAll('${T} .nl-row').length === 6`, `${at}Off: no task rows`, 8000);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-row')].every(r => r.dataset.depth === '1' && /task #\\d+/.test(r.textContent))`), `${at}Off: each item one level in, its task on its line`);
                assert.equal(await ev(`window.__taskReads.length`), before, `${at}Off asks nothing`);
                await ev(`localStorage.removeItem('coral-inbox-needs-tasks'); true`);
            }
            console.log(`ok ${w}`);
        }
        console.log('PASS Needs you on the shared row: slots line up, nesting by level, hover over Status and Time only, one task request, a phone strip');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
