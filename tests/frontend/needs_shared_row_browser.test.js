// Needs you on the shared Inbox row (goal #347, task #22404, the approved mock v4 "Unified Row Grammar"): goals, tasks, files, questions and a permission prompt use one set of slots.
// At 1280: Team (R1), Agent (R2), Status (R3) and Time (R4) line up on every row; a goal's items are rows under it, a task's items under the task (30 px a level); a hover puts the actions
// over Status and Time only: no row moves by a pixel, and Team and Agent stay where they are and stay clickable. Show tasks reads the tasks the rows name in ONE request after the first
// paint, keeps them between draws, and Off draws no task rows and asks nothing. At 390: Group by and Show tasks said as two chips under the header (a tap opens the toolbar), the title beside ⋯ or ▾, and one strip under the lines, the time at its end, no sideways scroll.
// The prompts sit under their goal and the goal's head carries no task progress (the Orchestrator's decisions A-C on task #22404). Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { swapTheme } = require('./helpers/theme');
const M = require('./helpers/inbox_row_measure');
const team = 'row-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const { Input } = client;
    const shot = require('./helpers/scene_shots')(Page);
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-group-review-goal'); localStorage.removeItem('coral-inbox-needs-filters'); localStorage.removeItem('coral-inbox-needs-show-tasks'); localStorage.setItem('coral-alerts-offered', '1'); localStorage.setItem('coral-alerts-reoffered', '1');` }); // the alerts strip drops in once the pointer is still, which would move every row under a hover
        let goals = null;
        for (const [w, h, mobile] of [[1280, 1300, false], [390, 2400, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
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
                const file = (n, name, m, goal, title, task, taskTitle, who, q) => ({ id: hex(n), name, media_type: /png$/.test(name) ? 'image/png' : /html$/.test(name) ? 'text/html' : 'text/markdown', size: 30, created_at: ago(m), task_id: task, task_title: taskTitle, source: 'upload', available: true, produced_by: who, tags: ['for review'], review_question: q, uri: 'coral://artifacts/' + hex(n), goal_id: goal, goal_title: title, version: n === 1 ? 3 : n === 3 ? 2 : 1 });
                const items = [file(1, 'checkout-mock-v3.html', 22, ${G.a}, 'Checkout flow refresh for Q4 launch', 412, 'Cart summary responsive layout', 'UI Dev', 'Updated cart totals bar at 390px and dark contrast tokens. OK to ship?'),
                    file(2, 'empty-cart-copy.md', 60, ${G.a}, 'Checkout flow refresh for Q4 launch', 418, 'Copy pass for empty cart screen', 'Designer', 'Do you approve the three short empty-state variants?'),
                    file(3, 'sync-conflict-diagram.png', 42, ${G.c}, 'Offline draft sync for mobile app', 421, 'Conflict resolver for offline edits', 'API Builder', 'Check the three-way merge branch before API Builder wires it.')];
                const R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const TASKS = { 412: ['Cart summary responsive layout', 'review_pending', 'UI Dev', ${G.a}], 418: ['Copy pass for empty cart screen', 'completed', 'Designer', ${G.a}], 389: ['Rotate webhook signing key schedule', 'in_progress', 'Release Pilot', ${G.b}], 421: ['Conflict resolver for offline edits', 'in_progress', 'API Builder', ${G.c}], 430: ['Release notes for webhooks', 'pending', 'Release Pilot', ${G.b}] };
                window.__addFile = (...a) => { items.push(file(...a)); return true; };
                window.__taskReads = []; window.__taskReadAt = [];
                window.fetch = (url, opts = {}) => { const pageURL = new URL(String(url), location.href);
                    if (pageURL.pathname === '/api/board/tasks' && pageURL.searchParams.has('id')) { window.__taskReads.push(pageURL.search); window.__taskReadAt.push(Date.now()); const ids = pageURL.searchParams.getAll('id').map(Number); return json({ tasks: ids.filter(i => TASKS[i]).map(i => ({ id: i, title: TASKS[i][0], status: TASKS[i][1], assigned_to: TASKS[i][2], goal_id: TASKS[i][3], board_id: '${team}' })) }); }
                    if (pageURL.pathname === '/api/team-artifacts') { const page = window.__reviewFixturePage(pageURL, location.href, { '${team}': items }); if (page) return json(page); }
                    if (pageURL.pathname === '/api/operator-asks') return json([
                        { board: '${team}', kind: 'ask', id: 41, asker: 'Orchestrator', text: 'Keep guest checkout enabled on the new mobile drawer?\\nAnalytics from the staging run show 38% of mobile shoppers check out without an account.', at: ago(14), goal_id: ${G.a}, goal_title: 'Checkout flow refresh for Q4 launch', task_id: 412, task_title: 'Cart summary responsive layout' },
                        { board: '${team}', kind: 'ask', id: 42, asker: 'Release Pilot', text: 'Which staging region should run the nightly webhook load test?\\nBoth staging-eu and staging-us have identical synthetic traffic fixtures ready.', at: ago(48), goal_id: ${G.b}, goal_title: 'Usage alerts and billing webhooks', task_id: 389, task_title: 'Rotate webhook signing key schedule' }]);
                    const u = window.__reviewFixtureURL(String(url), location.origin); if (u.pathname === '/api/board/${team}/artifacts' && (opts.method || 'GET') === 'GET') return json({ project: '${team}', artifacts: items, has_more: false });
                    return R(url, opts); }; return true; })()`);
            const AGENT = { name: 'rp', session_id: '00000001-0000-4000-8000-0000000000bb', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Release Pilot', working_directory: '/repo/rp', waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run: npm run migrate -- --dry-run --region staging-eu', waiting_since: new Date(Date.now() - 360000).toISOString(), board_project: team, board_subscriber: 'Release Pilot', board_task: { id: 389, status: 'in_progress', goal_id: G.b, goal_title: 'Usage alerts and billing webhooks', title: 'Rotate webhook signing key schedule', board: team }, sleeping: false };
            // the files and the questions this fixture serves are read before Needs you draws: the page loaded with the server's own (none), and a read the test forced later drew the files
            // after the rows were in, so Show tasks asked again for their tasks (task #24195). A real first load reads them before it draws; the list then asks for every task once.
            await ev(`Promise.all([import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)), import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true))]).then(() => true)`);
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); const m = await import(${S} + 'inbox_tab.js'); state.liveSessions = [${JSON.stringify(AGENT)}]; m.updateInboxTab(); window.switchNavTab('hub-inbox'); await m.selectInboxTab('needs'); return true; })()`);
            await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-group-head.nl-goal').length === 3 && document.querySelectorAll('${T} .nl-row').length === 6`, `${at}three goals and six items`, 20000);
            const rowsAt = Date.now(); // task #24195: the rows draw at once, only the task chips wait for the one read; the time to the chips is logged
            await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`);
            await waitFor(`document.querySelectorAll('${T} .nl-task').length === 4`, `${at}the four tasks the rows name, read after the first paint`, 10000).catch(async e => { console.error('task reads', await ev(`JSON.stringify([window.__taskReads, document.querySelectorAll('${T} .nl-task').length, [...document.querySelectorAll('${T} .nl-row')].map(r => r.dataset.depth + ' ' + r.textContent.slice(0, 60))])`)); throw e; });
            await waitFor(`[...document.querySelectorAll('${T} .nl-group-head.nl-goal .ir-status, ${T} .nl-task .ir-status')].every(s => s.textContent.trim()) && document.querySelectorAll('${T} .nl-task .ir-status .chip').length === 4`, `${at}each goal's state and each task's, read after the first paint`, 15000);
            console.log(`${at}task chips ${Date.now() - rowsAt} ms after the six rows`); await ev(framesJs(6));
            if (w === 1280) {
                assert.equal(await ev(`window.__taskReads.length`), 1, `${at}one request for every task the rows name ` + JSON.stringify(await ev(`window.__taskReads`)));
                assert.deepEqual(await ev(`new URLSearchParams(window.__taskReads[0]).getAll('id').map(Number).sort((a, b) => a - b)`), [389, 412, 418, 421], `${at}the one request names the four tasks: the agent's, the questions' and the files' rows, drawn apart on a loaded machine, wait for each other (task #24195)`);
                // spec 11: three polls ask nothing more (here, not after the hovers: the answers are kept 60 s, and a loaded machine can spend that long on the hovers)
                for (let k = 0; k < 3; k++) { await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`); await ev(framesJs(4)); }
                await new Promise(r => setTimeout(r, 2200)); // sleep-ok: proving a negative, no task read comes inside taskFacts' 2 s window
                assert.equal(await ev(`document.querySelectorAll('${T} .nl-task').length`), 4, `${at}after three polls the task rows are still there`);
                assert.equal(await ev(`window.__taskReads.length`), 1, `${at}three polls within the minute ask nothing`);
            }
            const rest = await ev(M.readRowsJs(T)), heads = rest.filter(r => /nl-group-head/.test(r.cls)), tasks = rest.filter(r => /nl-task/.test(r.cls)), items = rest.filter(r => /nl-row/.test(r.cls));
            M.assertRowNames(rest, at);
            assert.equal(await ev(`document.querySelectorAll('${T} .ir-brief').length`), 0, `${at}no Done-when brief under a goal in Needs you (mock v4)`);
            const goalCounts = title => ev(`[...document.querySelectorAll('${T} .nl-group-head.nl-goal')].find(h => h.querySelector('.ir-name').textContent.includes(${JSON.stringify(title)})).querySelector('.ir-context').textContent.trim()`);
            assert.equal(await goalCounts('Usage alerts'), '1 permission · 1 question · 2 unread', `${at}permission and question counts keep their order before the unread count (#23399)`);
            assert.equal(await goalCounts('Checkout flow'), '1 question · 2 to review · 3 unread', `${at}review counts name no files (#23846) and preserve question and unread counts (#23399)`);
            assert.equal(await goalCounts('Offline draft'), '1 to review · 1 unread', `${at}single review names no file (#23846), with its unread count (#23399)`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-row.nl-file')].filter(r => r.dataset.needsKey && !/release-notes/.test(r.textContent)).every(r => /“.+”/.test(r.querySelector('.ir-quote-line, .ir-context')?.textContent || ''))`), `${at}a file row quotes its question on line 2 (mock v4)`);
            assert.equal(await ev(`document.querySelectorAll('${T} .nl-section, ${T} .nl-subhead').length`), 0, `${at}no sections and no subheads`);
            assert.ok(heads.filter(g => /nl-goal/.test(g.cls)).every(g => g.team != null), `${at}each goal's head names its team ` + JSON.stringify(heads));
            assert.ok([...tasks, ...items].every(r => r.team == null), `${at}the rows under a goal take its team (none of their own) ` + JSON.stringify(rest.map(r => [r.title, r.team])));
            assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-group-head .ir-context')].every(m => !/tasks done/.test(m.textContent)) && !document.querySelector('${T} .nl-group-head .ir-prog')`), `${at}a goal's head carries no task progress in Needs you`);
            const prompt = items.find(r => /nl-permission/.test(r.cls)), goalB = heads.find(g => /Usage alerts/.test(g.title)), taskOf = tasks.find(t => /389/.test(t.key));
            assert.ok(prompt && prompt.depth === 2 && prompt.top > goalB.top && prompt.top > taskOf.top, `${at}the prompt sits under its goal, under its task ` + JSON.stringify([goalB, taskOf, prompt]));
            if (mobile) M.assertGoalHeadHeight(rest, at, 72); // a goal head on a phone: its title and its strip (task #23867; mock c504dec0 drops the count line and the chevron, task #26221)
            if (!mobile) {
                M.assertLinedUp(rest.filter(r => !/nl-task/.test(r.cls)), at); M.assertBodyCap(rest, at);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-task')].every(r => { const name = r.querySelector('.ir-mode-namecell') || r.querySelector('.ir-name'), kind = r.querySelector('.ir-kind'); const gap = name.getBoundingClientRect().left - kind.getBoundingClientRect().right; return gap >= 0 && gap <= 12; })`), `${at}task icon sits beside its actual name cell without empty columns (#24906 comment1521)`);
                for (const t of tasks) assert.ok(t.h <= 88, `${at}a title-only row stays compact, at most 88 px (Inbox mock v4, #23568 removes the reserved third line) ` + JSON.stringify(t));
                M.assertSameHeight(rest.filter(r => !/nl-task/.test(r.cls)), at, { goalHead: 82 }); // #23568: equal content stays equal height. A goal head is 82 px: its Open goal and ⋯ are on the action line under the top line, as on every row (the Operator, task #24184; was 62 px with Open goal on the time line, #23857)
                assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-group-head.nl-goal')].every(h => ![...h.querySelectorAll('.ir-context .ir-link')].some(b => b.textContent === 'Open goal') && !h.querySelector('.ir-id') && [...h.querySelectorAll('.ir-actions button')].some(b => b.textContent === 'Open goal'))`), `${at}Open goal is a hover-bar button, not a link in the line; no #N on a goal head (#23846)`);
                for (const sel of ['.nl-row.nl-question', '.nl-row.nl-permission', '.nl-row.nl-file']) await M.assertHover({ ev, Input, framesJs, scope: T, sel, rest, at });
                const q = items.find(r => /nl-question/.test(r.cls)); await M.assertFocusSwap({ ev, Input, framesJs, scope: T, sel: `[data-row-key="${q.key}"]`, rest, at });
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: h - 1 }); await ev('document.activeElement?.blur(); true'); await ev(framesJs(4));
                // a row with a new task arrives: one more request, naming that task (and, past the 60 s the answers are kept, the others again)
                const kept = await ev(`Date.now() - window.__taskReadAt[0] < 55e3`), readsBefore = await ev(`window.__taskReads.length`);
                await ev(`(window.__addFile(4, 'release-notes.md', 2, ${G.b}, 'Usage alerts and billing webhooks', 430, 'Release notes for webhooks', 'Release Pilot', 'Read before the tag?'), import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true))`);
                await waitFor(`window.__taskReads.slice(${readsBefore}).some(q => new URLSearchParams(q).getAll('id').includes('430'))`, `${at}the new task is asked for`, 8000);
                if (kept) assert.deepEqual(await ev(`window.__taskReads.slice(1).map(q => new URLSearchParams(q).getAll('id')).find(ids => ids.includes('430'))`), ['430'], `${at}only the new task's id, in one more request`);
            } else {
                M.assertPhoneStrip(rest.filter(r => !/nl-task/.test(r.cls)), at);
                assert.ok(await ev(`(() => { const heads = [...document.querySelectorAll('${T} .nl-group-head.nl-goal')]; return heads.length > 0 && heads.every(h => !h.querySelector('[data-ir-ctl=select], input[type=checkbox]')); })()`), `${at}no checkbox on a goal's head on a phone either (task #24167)`);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-group-head.nl-goal')].every(g => g.querySelector('.ir-more') && g.querySelector('[data-ir-ctl=fold]'))`), `${at}a goal head has ${'⋯ (Open goal on a phone, #23846) and ▾'}`);
                assert.equal(await ev(`[...document.querySelectorAll('${T} .nl-phone-chip')].map(b => b.textContent).join('|')`), 'Group: Goal|Tasks: On', `${at}the phone says Group by and Show tasks under its header (mock v4)`);
                assert.ok(await ev(`(() => { const c = document.querySelector('${T} .nl-phone-chips').getBoundingClientRect(), r = document.querySelector('${T} .ir-list').getBoundingClientRect(); return c.height > 0 && c.bottom <= r.top; })()`), `${at}the chips sit above the list`);
                await ev(`document.querySelector('${T} .nl-phone-chip').click(); true`);
                await waitFor(`document.querySelector('${T} .needs-ledger').classList.contains('nl-tools-open') && !!document.activeElement?.closest('.nl-visible-group:not(.nl-show-tasks)')`, `${at}a chip opens the toolbar at its control`, 5000);
                await ev(`document.querySelector('.nl-phone-count').click(); true`); await waitFor(`!document.querySelector('${T} .needs-ledger').classList.contains('nl-tools-open')`, `${at}the toolbar folds again`, 5000);
                assert.ok(await ev(`(() => { const ms = document.getElementById('main-stage'); return ms.scrollWidth <= ms.clientWidth; })()`), `${at}no sideways scroll`);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-row')].every(r => { const b = r.getBoundingClientRect(); return [...r.querySelectorAll('.nl-command, .nl-actions .btn')].every(n => n.getBoundingClientRect().right <= b.right + 1); })`), `${at}a command and the choices stay inside their row`);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-actions .btn')].filter(b => b.getClientRects().length).every(b => b.getBoundingClientRect().width < 300)`), `${at}a choice is its own width, not the row's`);
            }
            for (const theme of ['dark', 'light']) { await swapTheme(ev, theme); await waitFor(`document.getAnimations().every(a => a.playState !== 'running')`, 'drawn', 5000); await shot(`needs-shared-row-${w}-${theme}`); } await swapTheme(ev, 'light');
            if (mobile) { // a phone's Select mode: the items show their boxes; a goal's head shows none (task #24167)
                await ev(`document.querySelector('.nl-phone-select').click(); true`);
                await waitFor(`!!document.querySelector('${T} .ir-list.ir-selecting')`, `${at}Select mode is on`, 5000); await ev(framesJs(3)); await shot(`needs-shared-row-${w}-select`);
                assert.equal(await ev(`(() => { const seen = e => !!e && e.getClientRects().length > 0, L = e => Math.round(e.getBoundingClientRect().left), heads = [...document.querySelectorAll('${T} .nl-group-head.nl-goal')], box = [...document.querySelectorAll('${T} .nl-row[data-needs-key]:not(.nl-group-head):not(.nl-task) [data-ir-ctl=select]')].find(seen), depth = Number(box?.closest('.ir-row')?.dataset.depth || 0), step = parseFloat(getComputedStyle(document.querySelector('${T} .ir-list')).getPropertyValue('--ir-step')) || 16; return heads.length > 0 && !!box && heads.every(h => !seen(h.querySelector('input[type=checkbox]')) && Math.abs(L(box) - L(h.querySelector(':scope > .ir-kind')) - depth * step) <= 2) ? true : JSON.stringify({ heads: heads.map(h => L(h.querySelector(':scope > .ir-kind'))), box: box && L(box), depth, step }); })()`), true, `${at}in Select mode grouped items indent their boxes by depth * step; a goal's head has none and its flag sits flush left`);
                await ev(`document.querySelector('.nl-phone-select').click(); true`); await waitFor(`!document.querySelector('${T} .ir-list.ir-selecting')`, `${at}Select mode is off`, 5000);
            }
            if (!mobile) { // after the shots: Mark as read changes the counts and shows a notice
                // task #24167 (the Operator: a goal row should not be selectable): no box on a goal's head, its empty box column keeps the flag in line; its items keep their boxes
                const lineUp = `(() => { const heads = [...document.querySelectorAll('${T} .nl-group-head.nl-goal')].filter(h => h.getClientRects().length), box = [...document.querySelectorAll('${T} .nl-row[data-needs-key]:not(.nl-group-head):not(.nl-task) [data-ir-ctl=select]')].find(b => b.getClientRects().length), depth = Number(box?.closest('.ir-row')?.dataset.depth || 0), step = parseFloat(getComputedStyle(document.querySelector('${T} .ir-list')).getPropertyValue('--ir-step')) || 28, L = e => Math.round(e.getBoundingClientRect().left); return heads.length > 0 && !!box && heads.every(h => !h.querySelector('[data-ir-ctl=select], input[type=checkbox]') && Math.abs(L(box) - L(h.querySelector(':scope > .ir-kind')) - depth * step) <= 2) ? true : JSON.stringify({ heads: heads.map(h => L(h.querySelector(':scope > .ir-kind'))), box: box && L(box), depth, step }); })()`;
                assert.equal(await ev(lineUp), true, `${at}a goal's head has no checkbox and its flag sits all the way left, while grouped items indent their boxes by depth * step (tasks #24167, #24426)`);
                const itemBoxes = `[...document.querySelectorAll('${T} .nl-row[data-needs-key]:not(.nl-group-head):not(.nl-task) [data-ir-ctl=select]:not(:disabled)')]`;
                const picked = await ev(`(() => { const head = [...document.querySelectorAll('${T} .nl-group-head.nl-goal')].find(h => h.querySelector('.ir-name').textContent.includes('Checkout flow')), body = document.getElementById(head.querySelector('[data-ir-ctl=fold]').getAttribute('aria-controls')); const boxes = [...body.querySelectorAll('.nl-row[data-needs-key]:not(.nl-task) [data-ir-ctl=select]:not(:disabled)')]; boxes.forEach(b => b.click()); return boxes.length; })()`);
                assert.ok(picked >= 2, `${at}the open goal's items have their own boxes (${picked})`);
                await waitFor(`(document.querySelector('${T} .nl-summary strong')?.textContent || '') === '${picked} selected'`, `${at}the items picked inside an open goal are the selection: ${picked} selected`, 5000);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-summary button')].some(b => b.textContent === 'Mark as read' && !b.disabled)`), `${at}bulk actions are offered for items inside a goal`);
                await ev(`[...document.querySelectorAll('${T} .nl-summary button')].find(b => b.textContent === 'Mark as read').click(); true`);
                await waitFor(`!/selected/.test(document.querySelector('${T} .nl-summary strong')?.textContent || '')`, `${at}Mark as read runs on the picked items and clears the selection`, 8000);
                await ev(`document.querySelector('${T} .nl-summary .nl-check').click(); true`); // Select all: items only, never a goal
                const all = await ev(`${itemBoxes}.length`);
                await waitFor(`(document.querySelector('${T} .nl-summary strong')?.textContent || '') === '${all} selected' && !document.querySelector('${T} .nl-group-head.nl-goal.nl-is-selected')`, `${at}Select all counts the ${all} items and no goal`, 5000);
                await ev(`document.querySelector('${T} .nl-summary .btn-quiet:last-child')?.click(); true`);
            }
            if (!mobile) { // Show tasks Off: no task rows, each item one level in with its task named on its line; nothing is asked
                assert.equal(await ev(`document.querySelectorAll('.nl-show-tasks').length + ':' + document.querySelectorAll('.nl-visible-group:not(.nl-show-tasks)').length`), '1:1', `${at}one Group by and one Show tasks after many draws`);
                await ev(`(() => { const b = document.querySelector('.nl-show-tasks > button'); b.click(); return true; })()`);
                await waitFor(`!document.querySelector('${T} .nl-task') && document.querySelectorAll('${T} .nl-row').length === 7`, `${at}Off: no task rows`, 8000);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-row')].every(r => r.dataset.depth === '1' && /task #\\d+/.test(r.textContent))`), `${at}Off: each item one level in, its task on its line`);
                // a read a draw scheduled while On still goes (on a loaded machine the 60 s the answers are kept can run out during the test, task #24195); after that, Off asks nothing, polls too
                await new Promise(r => setTimeout(r, 2200)); // sleep-ok: lets a read scheduled before Off (2 s at most) go
                const before = await ev(`window.__taskReads.length`);
                for (let k = 0; k < 3; k++) { await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`); await ev(framesJs(4)); }
                await new Promise(r => setTimeout(r, 2200)); // sleep-ok: proving a negative, no task read comes inside taskFacts' 2 s window
                assert.equal(await ev(`window.__taskReads.length`), before, `${at}Off asks nothing`); assert.equal(await ev(`[...document.querySelectorAll('.nl-show-tasks > button')].map(b => b.getAttribute('aria-pressed')).join()`), 'false', `${at}the button says Off`);
                await ev(`localStorage.removeItem('coral-inbox-needs-show-tasks'); true`);
            }
            console.log(`ok ${w}`);
        }
        console.log('PASS Needs you on the shared row: slots line up, nesting by level, hover over Status and Time only, one task request, a phone strip');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
