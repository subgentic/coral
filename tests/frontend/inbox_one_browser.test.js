const { setNeedsToggle } = require('./helpers/needs_toggle');
// The dashboard's own Inbox on the shared sidebar (#7472, part 2 of one sidebar, UI/UX's audit c2596330 and its answers on the board): three groups (Needs you, Tasks, Saved) with counts, Needs you and Tasks listing
// their rows and Saved its header; one search box that names the group on screen and searches it, Display options (Saved's Filters and Sort) for Saved only; a group's name opens a table at 20/700 with its count
// (Needs you: Item, Team, When, and Folder, Asks and Goal columns when a row has one; Tasks: the one task row, State, Task, Priority, Team, Updated; Saved: Message, Saved, State, Action, with Open and Done as chips with counts and one Done or Reopen
// button per row); a task's page mounts the shared component for the one task (its text and reply box, no second heading) under a "← Tasks" link and a 17/700 title; a saved message's page has its own link
// back, a bar pinned at the foot (More with Remove, Open as the primary; the whole message is in the page, #7660); one empty line per group; both themes and 200% text; a phone's list is the page and an item the screen after
// it. Drives Chrome over CDP through agent_view_harness.js with the tasks, the saved list and the waiting agents stubbed.
const assert = require('node:assert/strict');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const { assertContextNumbers } = require('./helpers/context_numbers');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { pickSavedShow, savedShowJs } = require('./helpers/saved_show');
const { setTheme, auditRegion } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;

const now = Date.now();
const iso = ms => new Date(now - ms).toISOString();
const TASKS = [
    { id: 11, board_id: 'team-a', board_label: 'team-a', title: 'Review the release plan', priority: 'high', status: 'pending', created_by: 'Orchestrator', created_at: iso(7200000), updated_at: iso(3600000), revision: 1 },
    { id: 12, board_id: 'team-a', board_label: 'team-a', title: 'Write the release notes', priority: 'medium', status: 'in_progress', created_by: 'Orchestrator', created_at: iso(9000000), updated_at: iso(8000000), revision: 1 },
    { id: 13, board_id: 'team-b', board_label: 'team-b', title: 'Check the installer', priority: 'low', status: 'blocked', created_by: 'QA', created_at: iso(9500000), updated_at: iso(9400000), revision: 1 },
];
const SAVED = [
    { id: 1, kind: 'agent', ref: 'ag-one-session', key: '0000000000000000000a', title: 'Agent One', snippet: 'The release plan needs a rollback step.', agent_type: 'claude', saved_at: iso(600000), said_at: iso(900000), done_at: null },
    { id: 2, kind: 'agent', ref: 'ag-two-session', key: '0000000000000000000b', title: 'Agent Two', snippet: 'Ship on Tuesday, after QA.', agent_type: 'claude', saved_at: iso(1200000), said_at: iso(1500000), done_at: null },
    { id: 3, kind: 'agent', ref: 'ag-one-session', key: '0000000000000000000c', title: 'Agent One', snippet: 'An older note that is done.', agent_type: 'claude', saved_at: iso(86400000), said_at: iso(86500000), done_at: iso(80000000) },
];
const STUB = `(() => { const real = window.fetch; const J = (b, s) => Promise.resolve(new Response(JSON.stringify(b), { status: s || 200, headers: { 'Content-Type': 'application/json' } }));
    window.__saved = ${JSON.stringify(SAVED)}; window.__tasks = ${JSON.stringify(TASKS)}; window.__savedQs = [];
    window.fetch = (u, o) => { const url = new URL(String(u && u.url || u), location.origin), p = url.pathname, m = (o && o.method) || 'GET';
        if (p === '/api/board/tasks' && m === 'GET') return J({ tasks: window.__tasks });
        const teamTasks = /^\\/api\\/board\\/([^/]+)\\/tasks$/.exec(p); if (teamTasks && m === 'GET') return J({ tasks: window.__tasks.filter(t => t.board_id === decodeURIComponent(teamTasks[1])), total_open: window.__tasks.filter(t => t.board_id === decodeURIComponent(teamTasks[1])).length });
        let t = /^\\/api\\/board\\/([^/]+)\\/tasks\\/(\\d+)$/.exec(p); if (t && m === 'GET') return J({ ...window.__tasks.find(x => x.id === Number(t[2])), assigned_to: 'Operator', body: 'Please check the plan and say what is missing.' });
        if (/^\\/api\\/board\\/team-a\\/messages\\/all$/.test(p) && m === 'GET') return J([{ id: 1, subscriber_id: 'Operator', content: '@Orchestrator: Is the plan final?', created_at: new Date(Date.now() - 1800000).toISOString(), task_id: 11 }, { id: 2, subscriber_id: 'Orchestrator', content: 'Yes: **shipping Tuesday**, after the rollback step.', created_at: new Date(Date.now() - 900000).toISOString(), task_id: 11 }]);
        t = /^\\/api\\/saved\\/(\\d+)\\/message$/.exec(p); if (t) return J({ text: 'The whole message, in full: the plan needs a rollback step before Tuesday.', partial: false });
        t = /^\\/api\\/saved\\/(\\d+)$/.exec(p);
        if (t && m === 'PATCH') { const it = window.__saved.find(i => i.id === Number(t[1])); const body = JSON.parse(o.body); it.done_at = body.done ? new Date().toISOString() : null; return J({ ok: true }); }
        if (t && m === 'DELETE') { window.__saved = window.__saved.filter(i => i.id !== Number(t[1])); return J({ ok: true }); }
        if (p === '/api/saved' && m === 'GET') { window.__savedQs.push(url.search); const q = (url.searchParams.get('q') || '').toLowerCase(); const all = window.__saved;
            if (url.searchParams.get('limit') === '0') return J({ items: [], open: all.filter(i => !i.done_at).length, done: all.filter(i => i.done_at).length });
            const items = all.filter(i => !q || (i.snippet + ' ' + i.title).toLowerCase().includes(q));
            return J({ items, open: all.filter(i => !i.done_at).length, done: all.filter(i => i.done_at).length }); }
        return real(u, o); }; return true; })()`;
const AGENTS = (waiting) => waiting ? [
    { name: 'ag-one', session_id: '00000001-0000-4000-8000-000000000001', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent One', working_directory: '/repo/a', waiting_for_input: true, waiting_kind: 'permission', waiting_since: iso(300000), board_project: 'team-a', sleeping: false, goal: { id: 5, title: 'Ship 169', board: 'team-a' } },
    { name: 'ag-two', session_id: '00000002-0000-4000-8000-000000000002', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent Two', working_directory: '/repo/b', waiting_for_input: true, waiting_kind: 'permission', waiting_since: iso(120000), board_project: 'team-b', sleeping: false },
] : [];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const mouseTo = (x, y) => Input.dispatchMouseEvent({ type: 'mouseMoved', x, y }); // the runner's Chrome has a mouse: where it last was is where it is, so a test of what is shown at rest puts it somewhere neutral first (the page's empty corner)
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await new Promise(r => setTimeout(r, 400)); /* sleep-ok: a screenshot waits out transitions */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const pane = '.sidebar-pane[data-pane="hub-inbox"]';
    const attn = `${pane} .view-list-item:is([data-key="needs"], [data-key="tasks"], [data-key="goals"], [data-key="saved"])`; // the Needs attention folders; the chat folders under them have their own suite (mailbox_chats)
    const ON_SCALE = `(root, sizes) => { const want = getComputedStyle(document.body).fontFamily, out = [];
        for (const e of root.querySelectorAll('*')) { if (!e.getClientRects().length || e.matches('.material-icons, .sr-only, pre, code, svg, svg *') || e.closest('pre, code')) continue;
            if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
            const c = getComputedStyle(e), px = parseFloat(c.fontSize); const label = e.tagName + '.' + e.className + ' "' + e.textContent.trim().slice(0, 24) + '" ' + c.fontSize + '/' + c.fontWeight;
            if (c.fontFamily !== want) out.push('family ' + label); else if (!sizes.includes(px)) out.push('size ' + label); else if (!['400', '500', '600', '700'].includes(c.fontWeight)) out.push('weight ' + label); }
        return out; }`;
    const SCALE = '[11, 12, 12.5, 13, 13.5, 14, 15, 17, 20]'; // 15 px is a row's headline and 13.5 px its words (#19812, the approved list design); 12.5 px the shared row's metadata, --fs-ledger-meta (task #22405)
    const setAgents = waiting => ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); const m = await import((window.__coralStatic || '/static/') + 'inbox_tab.js'); state.liveSessions = ${JSON.stringify(AGENTS(waiting))}; m.updateInboxTab(); return true; })()`);
    const tableTitle = () => ev(`(document.querySelector('#group-table-title') || {}).textContent`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, h, mobile] of [[1280, 820, false], [1024, 768, false], [390, 844, true]]) {
            const at = `${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await showTasksTab(Page); // the Tasks tab is shown again for this suite (#22109)
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`localStorage.clear(); localStorage.setItem('coral-test-tasks-tab', '1'); window.__coralReady.startup('liveList', 'liveListLoaded', 'settings')`);
            await setAgents(true);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`!document.querySelector('${pane}').hidden && document.querySelectorAll('${attn}').length === 4`, at + 'the Inbox pane', 10000);
            await waitFor(`document.querySelector('${pane} .view-list-item[data-key="tasks"] .view-list-count').textContent === '3' && document.querySelector('${pane} .view-list-item[data-key="saved"] .view-list-count').textContent === '2'`, at + 'the counts', 10000);

            assert.deepEqual(await ev(`[...document.querySelectorAll('${attn} .view-list-name')].map(e => e.textContent)`), ['Needs you', 'Saved', 'Goals', 'Tasks'], at + 'the folders (#7785; the Operator\'s order, #21325)');
            assert.deepEqual(await ev(`[...document.querySelectorAll('${attn} .view-list-count')].map(e => e.textContent)`), ['2', '2', '0', '3'], at + 'with their counts (Goals has its own now: none open in this world)');
            assert.equal(await ev(`document.querySelectorAll('${pane} li.sb-row, ${pane} .sgroup-header').length`), 0, at + 'the pane lists folders only: the rows are the table\'s');
            if (!mobile) assert.equal(await ev(`Math.round(document.querySelector('${pane} .view-list-item').getBoundingClientRect().height) >= 36`), true, at + 'a folder is at least 36 px high');
            if (!mobile) assert.deepEqual(await ev(`(() => { const t = document.querySelector('${pane} .view-list-title'), n = document.querySelector('${pane} .view-list-item .view-list-icon'); const left = e => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(r.getBoundingClientRect().left); }; return [left(t), left(n)]; })()`).then(([t, n]) => Math.abs(t - n) <= 1), true, at + 'the section title starts at the folders\' icon column (#8866)');
            if (!mobile) assert.equal(await ev(`(() => { const probe = document.createElement('i'); probe.style.color = 'var(--text-muted)'; document.body.append(probe); const want = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(document.querySelector('${pane} .view-list-title')).color === want; })()`), true, at + 'the section title is the scheme\'s tertiary, --text-muted (#7883)');

            assert.equal(await ev(`document.querySelector('${pane} .sidebar-search-input').getAttribute('aria-label')`), 'Search waiting on you', at + 'the search is named for the group on screen');
            assert.equal(await ev(`document.querySelector('${pane} [data-display-button]').hidden`), true, at + 'Display options is for Saved only');
            assert.equal(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true, at + 'no sideways scroll');
            assert.equal(await ev(`document.getElementById('inbox-title') === null && document.getElementById('inbox-tablist') === null`), true, at + 'the old title and tab strip are gone');

            if (mobile) {
                await waitFor(`!!document.querySelector('#group-table-view .nl-row') && !!document.querySelector('#top-phone-bar .nl-phone-title') && document.getElementById('group-table-view').getClientRects().length > 0`, at + 'the phone opens on the ledger with its title in the phone bar and no tab strip (#13596)', 10000);
                assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .view-list-nav, #group-table-view [role=tablist]:not(.inbox-needs-tabs)')].filter(e => e.getClientRects().length).length`), 0, at + 'no tab strip on a phone');
                assert.equal(await ev(`[...document.querySelectorAll('#mobile-inbox-list .sidebar-hide-btn')].some(b => b.getClientRects().length > 0)`), false, at + 'no Hide on a phone');
                await shot(`inbox-one-list-${w}`);
                await ev(`document.querySelector('header.top-bar .phone-menu-btn').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu .nav-drawer-folder')`, at + 'the drawer lists the folders', 8000);
                await ev(`[...document.querySelectorAll('#nav-more-menu .nav-drawer-folder')].find(b => b.querySelector('.nav-drawer-label').textContent === 'Tasks').click(); true`);
                await waitFor(`!!document.querySelector('#group-table-view .dt-primary')`, at + 'the Tasks folder of the drawer opens Tasks', 8000);
                await ev(`document.querySelector('#group-table-view .dt-primary').click(); true`);
                await waitFor(`document.getElementById('inbox-page').getClientRects().length > 0 && !!document.querySelector('#inbox-page .ibx-reply-input')`, at + 'the task as a screen of its own', 10000);
                assert.equal(await ev(`document.querySelector('#inbox-page .goals-back').textContent.trim()`), '\u2190 Tasks', at + 'with the way back, to the folder it came from');
                assert.equal(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), true, at + 'no sideways scroll on a task');
                await shot(`inbox-one-task-${w}`);
                await ev(`document.querySelector('#inbox-page .goals-back').click(); true`);
                await waitFor(`document.getElementById('group-table-view').getClientRects().length > 0 && document.getElementById('inbox-page').hidden`, at + 'back is the Tasks table', 4000);
                continue;
            }

            // #22094 replaces the Needs you table with a ledger. Keep ordering,
            // row context, search and typography coverage on its new elements.
            await waitFor(`document.querySelectorAll('#group-table-view .nl-permission').length === 2 && document.getElementById('group-table-view').checkVisibility()`, at + 'the first group as a ledger', 10000);
            assert.equal(await tableTitle(), 'Needs you', at + 'Needs you first');
            assert.equal(await ev(`(() => { const b = document.querySelector('#group-table-view .gt-toolbar'); return !!b?.querySelector('input[type=search]') && !b.querySelector('.team-tb-action,.group-chip'); })()`), true, at + 'the shared search remains without a create action or folder chips');
            assert.deepEqual(await ev(`(${ON_SCALE})(document.getElementById('group-table-view'), [11,12,12.5,13,13.5,14,15,17,18,20])`), [], at + 'ledger text stays on the approved type scale');

            // grouped by goal (the default), a prompt sits under its goal's head, and the row says its team only when the head does not: Agent One's goal head is team-a's, Agent Two is not tied to a goal (that head comes last)
            assert.deepEqual(await ev(`(() => { const headOf = r => { for (let e = r.parentElement; e; e = e.parentElement) if (e.id) { const t = document.querySelector('[aria-controls="' + e.id + '"]'); if (t) return t.closest('.nl-group-head'); } return null; }; return [...document.querySelectorAll('#group-table-view .nl-permission')].map(r => r.querySelector('.nl-title').textContent.split(' asked for permission')[0] + '|' + (r.querySelector('.team-label-link') || headOf(r)?.querySelector('.team-label-link'))?.textContent.trim()); })()`), ['Agent Two|team-b', 'Agent One|team-a'], at + 'each waiting agent keeps its team context; Agent Two (no goal, 2 min) is a row of its own above Agent One\'s goal (5 min), newest first (task #23894)');
            assert.equal(await ev(`document.querySelectorAll('#group-table-view table').length`), 0, at + 'the ledger replaces the old column headings');
            assert.equal(await ev(`document.querySelector('#group-table-view .needs-ledger').getAttribute('aria-label')`), 'Needs you', at + 'the list has an accessible name');
            assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .nl-permission')].every(r => r.querySelector('time') && r.querySelector('.nl-actions') && r.querySelector('a,button'))`), true, at + 'time, actions and context remain in each row');
            await shot(`inbox-one-needs-${w}`);
            // Goal context formerly occupied a column. In the ledger's flat view it
            // stays an actual link inline before the team (#22746), with the title in its hover/accessible name.
            await setNeedsToggle(ev, waitFor, false);
            const goalRef = `document.querySelector('#group-table-view .nl-permission .ir-title-meta .ir-refs a.ir-numbered[title="#5 Ship 169"]')`;
            await waitFor(`${goalRef}`, at + 'the flat row retains its inline goal link');
            assert.deepEqual(await ev(`(() => { const a = ${goalRef}; return [a.textContent, a.getAttribute('aria-label'), a.closest('.ir-row').querySelector('.ir-side > .ir-team .team-label-link')?.textContent.trim()]; })()`), ['#5', '#5 Ship 169', 'team-a'], at + 'number only, full accessible name, and the team in the team column');
            await assertContextNumbers(ev, at + 'flat goal reference');


            // The shared search still narrows and clears the ledger.
            await ev(`(() => { const i = document.querySelector('${pane} .sidebar-search-input'); i.value = 'two'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === 1`, at + 'the search narrows Needs you', 5000);
            await ev(`(() => { const i = document.querySelector('${pane} .sidebar-search-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === 2`, at + 'cleared', 5000);

            // Tasks
            await ev(`window.switchNavTab('hub-inbox', { folder: 'tasks' }); true`);
            await waitFor(`document.querySelector('#group-table-title').textContent === 'Tasks'`, at + 'Tasks opens its table', 8000);
            assert.equal(await ev(`document.querySelector('${pane} .sidebar-search-input').getAttribute('aria-label')`), 'Search tasks', at + 'the search is named for Tasks now');
            // the one task row (#7737): a table on a desktop (State, Task, Team, Updated), the two-line column on a phone; one word set for the state (the Inbox's "Open" is Queued)
            const wide = await ev(`!document.querySelector('#group-table-view .dt-box').classList.contains('dt-folded')`);
            if (wide) assert.deepEqual(await ev(`[...document.querySelectorAll('#group-table-view th')].map(h => h.textContent.replace(/[↑↓↕]/g, '').trim()).filter(Boolean)`), ['State', 'Task', 'Team', 'Updated'], at + 'State, Task, Team, Updated (no Priority, #8784)');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#group-table-view .dt-table tbody tr')].map(r => [r.querySelector('.dt-primary').textContent, r.querySelector('.dt-state').textContent, getComputedStyle(r.querySelector('td[data-key="team"]')).display === 'none' ? '' : r.querySelector('td[data-key="team"]').textContent].join('|'))`),
                wide ? ['Review the release plan|Queued|team-a', 'Write the release notes|In progress|team-a', 'Check the installer|Blocked|team-b'] : ['Review the release plan|Queued|', 'Write the release notes|In progress|', 'Check the installer|Blocked|'], at + 'rows in order, with no Priority column (#8784)');
            assert.deepEqual(await ev(`(${ON_SCALE})(document.getElementById('group-table-view'), ${SCALE})`), [], at + 'every text of the tasks table is on the scale');
            await ev(`document.querySelector('#group-table-view .dt-primary').click(); true`);
            await waitFor(`!!document.querySelector('#inbox-page .ibx-reply-input') && document.getElementById('inbox-page').checkVisibility()`, at + "the Inbox task page", 10000);
            assert.equal(await ev(`location.pathname`), '/inbox/tasks/team-a/11', at + 'one task URL');
            assert.equal(await ev(`document.querySelector('#inbox-page .goals-back').textContent.trim()`), '← Tasks', at + 'back names the Tasks folder');
            assert.equal(await ev(`document.querySelector('#team-task-title').textContent`), '#11 Review the release plan', at + 'one title');
            assert.match(await ev(`document.querySelector('#inbox-page .team-task-body').textContent`), /Please check the plan/, at + 'the task description');
            assert.equal(await ev(`[...document.querySelectorAll('#inbox-page .ibx-task-title')].filter(e => e.getClientRects().length).length`), 0, at + 'no second title');
            assert.equal(await ev(`document.querySelectorAll('#inbox-page .ibx-reply-input').length`), 1, at + 'one reply box');
            await shot(`inbox-one-task-${w}`);
            await ev(`document.querySelector('#inbox-page .goals-back').click(); true`);
            await waitFor(`document.getElementById('group-table-view').checkVisibility() && location.pathname === '/inbox/tasks'`, at + 'back is the Inbox Tasks table', 8000);
            await ev(`window.switchNavTab('hub-inbox'); true`);

            // Saved
            await ev(`document.querySelector('${pane} .view-list-item[data-key="saved"]').click(); true`);
            await waitFor(`document.querySelector('#group-table-title').textContent === 'Saved' && document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 2`, at + 'Saved opens its list', 10000);
            assert.equal(await ev(`document.querySelector('${pane} .sidebar-search-input').getAttribute('aria-label')`), 'Search saved messages', at + 'the search says it is for saved messages');
            assert.equal(await ev(`document.querySelector('${pane} [data-display-button]').hidden`), false, at + 'Display options is there for Saved');
            const savedBar = await ev(`(() => { const b = document.querySelector('#group-table-view .gt-toolbar'), s = b.querySelector('.gt-search, input[type=search]'); return { w: Math.round(s.getBoundingClientRect().width), left: Math.round(s.getBoundingClientRect().left), chipsOnLine: [...b.querySelectorAll('.group-chip, .team-tb-pills .goals-chip')].filter(c => c.getClientRects().length).length, chipsInHead: document.querySelectorAll('#group-table-view .group-table-head ~ .group-table-chips, #group-table-view .group-table-head .group-chip').length, label: s.getAttribute('aria-label') }; })()`);
            // the search is under the title, at its left edge (task #23103: the title row, then the search row)
            const gap = await ev(`(() => { const row = document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-search-row'), h = row.querySelector('.inbox-folder-head').getBoundingClientRect(), q = row.querySelector('input[type=search]').getBoundingClientRect(); return [Math.round(q.top - h.bottom), Math.round(q.left - h.left)]; })()`);
            assert.ok(gap[0] >= -1 && gap[0] <= 12 && Math.abs(gap[1]) <= 40, at + `the search box is under the title, at its left: ${JSON.stringify(gap)}`);
            assert.deepEqual([savedBar.chipsOnLine, savedBar.chipsInHead, savedBar.label], [0, 0, 'Search saved'], at + 'Saved has no Open | Done chips on the toolbar line or under the title (mock v4, task #22754: Show is in Filters), and the page\'s field says what it searches');
            // a row as the Saved mock draws it (#22108): a kind icon, the name (14/600) on line 1, the agent as an icon at the right; no buttons at rest, Remove from Saved and More on the row's hover or keyboard focus
            await mouseTo(2, 2);
            const ROW = '#group-table-view .saved-ledger .sl-row';
            const look = await ev(`(() => { const r = document.querySelector('${ROW}'), name = r.querySelector('.ir-name'), cs = getComputedStyle(name); return { name: [cs.fontSize, cs.fontWeight], agent: r.querySelector('.ir-agent')?.title, acts: getComputedStyle(r.querySelector('.ir-actions')).visibility }; })()`); // the shared row (task #22405): the agent's dot is titled with its name; the hover actions are hidden at rest
            assert.deepEqual([look.name[0], look.name[1], look.agent, look.acts], ['14px', '600', 'Agent One', mobile ? look.acts : w === 1024 && await ev(`matchMedia('(hover: none)').matches`) ? 'visible' : 'hidden'], at + 'the name at 14/600, the agent as an icon, no buttons at rest: ' + JSON.stringify(look));
            if (!mobile) { // a phone has no hover bar: its actions are in the row's ⋯ (checked below)
                await ev(`document.querySelector('${ROW} .ir-name').focus(); true`);
                await waitFor(`getComputedStyle(document.querySelector('${ROW} .ir-actions')).visibility === 'visible'`, at + 'the actions show when the keyboard is on the row', 3000);
                assert.deepEqual(await ev(`[...document.querySelector('${ROW} .ir-actions').querySelectorAll(':scope > button')].map(b => b.getAttribute('aria-label').split(':')[0])`), ['Remove', 'More actions'], at + 'Remove and More (a message has no star)');
                await ev(`document.activeElement.blur(); true`);
                const rowAt = await ev(`(() => { const r = document.querySelector('${ROW}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
                await mouseTo(rowAt.x, rowAt.y);
                await waitFor(`getComputedStyle(document.querySelector('${ROW} .ir-actions')).visibility === 'visible' && [...document.querySelector('${ROW}').querySelectorAll('.ir-side > .ir-passive')].every(e => getComputedStyle(e).visibility === 'visible')`, at + 'hover shows actions while status and time remain visible (#22901)', 3000);
                assert.equal(await ev(`(() => { const r=document.querySelector('${ROW}'), bar=r.querySelector('.ir-actions').getBoundingClientRect(), meta=[r.querySelector('.ir-title'), ...r.querySelectorAll('.ir-side > .ir-passive')]; return meta.every(e=>e.getBoundingClientRect().bottom <= bar.top + 1); })()`), true, at + 'hover actions sit below the title, status and time without covering them');
            } else assert.equal(await ev(`(() => { const m = document.querySelector('${ROW} .ir-more'); return !!m && m.getClientRects().length > 0 && /^More actions: /.test(m.getAttribute('aria-label')); })()`), true, at + 'a phone row: its actions behind the ⋯ in the strip');
            await mouseTo(2, 2);
            if (w === 1024) { // a touch screen has no hover: the actions are always drawn
                await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
                await waitFor(`matchMedia('(hover: none)').matches && getComputedStyle(document.querySelector('${ROW} .ir-actions')).visibility === 'visible'`, at + 'the actions show on touch without hover or focus', 3000);
            }
            assert.deepEqual(await ev(savedShowJs), ['Open*', 'Done'], at + 'Show in Filters is Open, with Open and Done (task #22754)');
            assert.deepEqual(await ev(`(${ON_SCALE})(document.getElementById('group-table-view'), ${SCALE})`), [], at + 'every text of the saved list is on the scale');
            await shot(`inbox-one-saved-${w}`);
            // Display options hold Filters and Sort, and no second search box
            await ev(`document.querySelector('${pane} [data-display-button]').click(); true`);
            await waitFor(`!!document.querySelector('#inbox-saved-bar .list-bar-select, #inbox-saved-bar select')`, at + 'Filters and Sort in Display options', 5000);
            assert.equal(await ev(`document.querySelector('#inbox-saved-bar .list-bar-search') === null`), true, at + 'and no second search box');
            await ev(`document.querySelector('${pane} [data-display-button]').click(); true`);
            // Mark done (in More) moves a row to Done, and Reopen brings it back
            const menuPick = word => ev(`(async () => { const r = document.querySelector('${ROW}'), t = r.querySelector('.ir-more'); if (t.getAttribute('aria-expanded') !== 'true') t.click(); const find = () => [...r.querySelectorAll('[role=menuitem]')].find(x => x.textContent.trim() === '${word}'); let b = find(); for (let n = 0; !b && n < 60; n++) { await new Promise(f => setTimeout(f, 50)); b = find(); } if (!b) return false; b.click(); return true; })()`); // the shared row builds its ⋯ menu on first open (task #22405)
            assert.equal(await menuPick('Mark done'), true, at + 'More holds Mark done');
            await waitFor(`document.querySelectorAll('${ROW}').length === 1`, at + 'Mark done moves the row out of Open', 8000);
            assert.equal(await ev(`document.getElementById('inbox-live').textContent`), 'Marked done', at + 'a polite line says so');
            await ev(pickSavedShow('done'));
            await waitFor(`document.querySelectorAll('${ROW}').length === 2`, at + 'Done lists them', 8000);
            assert.equal(await menuPick('Reopen'), true, at + 'More holds Reopen');
            await waitFor(`document.querySelectorAll('${ROW}').length === 1`, at + 'Reopen takes it out of Done', 8000);
            await ev(pickSavedShow('open'));
            await waitFor(`document.querySelectorAll('${ROW}').length === 2`, at + 'back on Open with both', 8000);
            // the search is the server's, and the table says so
            await ev(`(() => { const i = document.querySelector('${pane} .sidebar-search-input'); i.value = 'rollback'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelectorAll('${ROW}').length === 1 && /every saved message/.test(document.querySelector('#group-table-view .group-table-note').textContent)`, at + 'the search narrows Saved and says it covers all', 8000);
            assert.ok((await ev(`window.__savedQs`)).some(q => /q=rollback/.test(q)), at + 'the server did the matching');
            await ev(`(() => { const i = document.querySelector('${pane} .sidebar-search-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelectorAll('${ROW}').length === 2`, at + 'cleared', 8000);

            // the group on screen is kept in this browser, and a newly waiting agent is still announced while Saved is shown
            assert.equal(await ev(`localStorage.getItem('coral.inbox.tab')`), 'saved', at + 'the group last on screen is remembered');
            await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); const m = await import((window.__coralStatic || '/static/') + 'inbox_tab.js');
                state.liveSessions = [...state.liveSessions, { ...state.liveSessions[0], name: 'ag-three', session_id: '00000003-0000-4000-8000-000000000003', display_name: 'Agent Three' }]; m.updateInboxTab(); return true; })()`);
            await waitFor(`/Agent Three needs you/.test(document.getElementById('inbox-live').textContent)`, at + 'the announcement while Saved is shown', 5000);
            await setAgents(true);
            // a saved message's page: its link back, the message, and a bar with the primary last
            await ev(`document.querySelector('${ROW} .ir-name').click(); true`);
            await waitFor(`!!document.querySelector('#inbox-page .item-bar') && document.getElementById('inbox-page').checkVisibility()`, at + "the saved message's page", 8000);
            assert.equal(await ev(`document.querySelector('#inbox-page > .back-link').textContent`), '← Saved', at + 'back names Saved');
            assert.deepEqual(await ev(`(() => { const t = getComputedStyle(document.querySelector('#inbox-page .wf-item-title')); return [t.fontSize, t.fontWeight]; })()`), ['20px', '700'], at + 'the title is 20/700 (the item page title, Goal #84)');
            assert.match(await ev(`document.querySelector('#inbox-page .inbox-saved-snippet').textContent`), /rollback step|Tuesday/, at + 'the message is on the page');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#inbox-page .item-bar > .btn, #inbox-page .item-bar > .wf-more > .btn')].filter(b => b.getClientRects().length).map(b => (b.getAttribute('aria-haspopup') === 'menu' ? 'More' : b.textContent.trim()) + (b.classList.contains('btn-primary') ? '*' : ''))`), ['More', 'Open in Chats*'], at + 'the bar: More, Open, the primary last (no Read the whole message: the text is on the page)');
            // Foot strips reserve viewport space: the action bar belongs at the
            // layout's foot, above any offer and phone navigation, not behind it.
            await waitFor(`(() => { const bar = document.querySelector('#inbox-page .item-bar'); return !!bar && [...bar.querySelectorAll('button,a')].filter(e => e.checkVisibility()).every(e => { const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); return e === hit || e.contains(hit); }); })()`, at + 'the action notice is placed above the saved-message bar', 5000);
            const foot = await ev(`(() => { const bar = document.querySelector('#inbox-page .item-bar'), r = bar.getBoundingClientRect(), layout = document.querySelector('.layout').getBoundingClientRect(); const obstacles = [...document.querySelectorAll('#alerts-offer-banner,#usage-offer-banner,#phone-nav')].filter(e => e.checkVisibility()).map(e => e.getBoundingClientRect()); return { bottom: r.bottom, foot: layout.bottom, vh: innerHeight, clear: obstacles.every(b => r.bottom <= b.top + 1), hit: [...bar.querySelectorAll('button,a')].filter(e => e.checkVisibility()).every(e => { const b = e.getBoundingClientRect(), t = document.elementFromPoint(b.left+b.width/2,b.top+b.height/2); return e === t || e.contains(t); }) }; })()`);
            assert.ok(foot.bottom <= foot.vh + 1 && Math.abs(foot.bottom - foot.foot) <= 1 && foot.clear && foot.hit, at + 'the action bar is at the available foot and its controls are clear: ' + JSON.stringify(foot));
            assert.deepEqual(await ev(`(${ON_SCALE})(document.getElementById('inbox-page'), ${SCALE})`), [], at + "every text of the message's page is on the scale");
            await waitFor(`/whole message, in full/.test(document.querySelector('#inbox-page .ibx-saved-body').textContent)`, at + 'the whole message is shown at once', 8000);
            assert.equal(await ev(`!!document.querySelector('#inbox-page .ibx-saved-toggle')`), false, at + 'there is no Read the whole message button');
            await shot(`inbox-one-message-${w}`);
            // Remove is behind More
            assert.equal(await ev(`[...document.querySelectorAll('#inbox-page .wf-more-menu button')].some(b => b.getClientRects().length > 0)`), false, at + 'Remove is not on the page until More opens');
            await ev(`document.querySelector('#inbox-page .wf-more > .btn').click(); true`);
            await ev(`[...document.querySelectorAll('#inbox-page .wf-more-menu button')].find(b => /Remove/.test(b.textContent)).click(); true`);
            await waitFor(`document.getElementById('group-table-view').checkVisibility() && document.querySelectorAll('${ROW}').length === 1`, at + 'Remove takes it from the list and returns to the table', 8000);
            assert.equal(await ev(`document.querySelector('${pane} .view-list-item[data-key="saved"] .view-list-count').textContent`), '1', at + "and the folder's count");

            // nothing waiting: one empty line
            await setAgents(false);
            await ev(`document.querySelector('${pane} .view-list-item[data-key="needs"]').click(); true`);
            await waitFor(`document.querySelector('#group-table-title').textContent === 'Needs you' && !!document.querySelector('#group-table-view .empty-state-line')`, at + 'the empty Needs you', 8000);
            assert.deepEqual(await ev(`(() => { const l = document.querySelector('#group-table-view .empty-state-line'), c = getComputedStyle(l); return [l.textContent, c.fontSize, c.fontWeight]; })()`), ['You’re all caught up', '15px', '600'], at + 'one empty line, 15/600 in the approved list (#19824: a centred card, the line strong)');
            await shot(`inbox-one-empty-${w}`);
            await setAgents(true);

            // both themes and 200% text
            if (w === 1280) for (const theme of ['dark', 'light']) for (const zoom of ['', '32px']) {
                const how = at + `${theme}${zoom ? ', 200% text' : ''}: `;
                await setTheme(ev, theme); await ev(`document.documentElement.style.fontSize = ${JSON.stringify(zoom)}; true`);
                await ev(`window.switchNavTab('hub-inbox', { folder: 'tasks' }); true`);
                await waitFor(`document.querySelector('#group-table-title').textContent === 'Tasks'`, how + 'the tasks table', 8000);
                const au = await auditRegion(ev, ['.sidebar', '#group-table-view']);
                assert.deepEqual(au.fails.map(f => `${f.sel} ${f.what} ${f.ratio}`), [], how + 'the sidebar and the table: contrast');
                await ev(`document.querySelector('#group-table-view .dt-primary').click(); true`);
                await waitFor(`!!document.querySelector('#inbox-page .ibx-reply-input')`, how + 'a task', 8000);
                const au2 = await auditRegion(ev, ['#inbox-page']);
                assert.deepEqual(au2.fails.map(f => `${f.sel} ${f.what} ${f.ratio}`), [], how + "a task's page: contrast");
                assert.equal(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), true, how + 'no sideways scroll');
            }
            await setTheme(ev, 'dark'); await ev(`document.documentElement.style.fontSize = ''; true`);
        }
        console.log('PASS inbox one sidebar: groups, tables, a task\'s page and a saved message\'s page, search, Display options, empty line, phone screens');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
