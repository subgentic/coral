// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// The Inbox on a regular (local) Coral (#4811), against the real isolated server: the dashboard's own Inbox: two tabs, Needs you and Saved for later (one panel at a time, as the hub's), no frame.
//   - the Inbox tab is on a plain local Coral, right after Agents, with the number of agents waiting for input as its badge; its page lists those agents under "Needs you" (each opens that agent) and
//     everything saved under "Saved for later" (the one Saved list, moved in: #saved-view inside #inbox-local), with no right-hand panel;
//   - the Inbox's Saved folder, where the scope is all (home and any page without an agent or team), is everything's list; Escape leaves it (the top bar's bookmark is gone, #9929);
//   - an agent's page and a team's page keep the scoped list in the right sidebar, and the list goes back to the sidebar when the Inbox is left;
//   - Open board from the page lands at the message, the jump bar's Back to Saved returns to the Inbox; on a phone the Inbox is in the view dropdown.
// The hub path (the frame) is inbox_tab_browser's. Seven bookmarks on two teams, three mock agents (one waiting). Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { OPEN_INBOX_SAVED } = require('./helpers/open_inbox_saved');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');

const tabBtn = name => `import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('${name}')).then(() => true)`; // the Inbox's groups (the sidebar's): the one on screen is a table in the centre
const openSavedFolder = async ev => { await ev(OPEN_INBOX_SAVED); }; // the Inbox tab, then its Saved folder (the top bar's bookmark is gone, #9929)

const hex = i => i.toString(16).padStart(20, '0');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const shot = require('./helpers/browser_shot')(Page);
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const settle = (cond, label) => waitFor(cond, label, 8000);
    const key = async (k, code) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code }); };
    const state = () => ev(`(() => { const vis = id => { const e = document.getElementById(id); return !!e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0; };
        const ui = document.getElementById('saved-ui'); const dock = document.getElementById('agentic-state'); const tabs = [...document.querySelectorAll('.top-nav-tabs > .top-nav-tab[data-arg]')].filter(t => !t.hidden && t.style.display !== 'none').map(t => t.dataset.arg);
        const gt = vis('group-table-view') && /^hub-inbox:/.test(document.getElementById('group-table-view').dataset.group); // a group's table or an item's page, both the Inbox's own
        return { dockHeading: (document.getElementById('saved-ui')?.getAttribute('aria-label') || ''), dockRows: [...document.querySelectorAll('#saved-table tbody .dt-primary')].map(r => r.textContent.replace(/^[^,]*, /, '')).sort(), inbox: vis('inbox-view') || gt, local: vis('inbox-local') || gt, frame: !!document.getElementById('inbox-frame'), saved: vis('group-table-view') && document.getElementById('group-table-view').dataset.group === 'hub-inbox:saved', uiIn: ui && (ui.parentElement.id), heading: (document.getElementById('group-table-title') || {}).textContent,
            rows: document.getElementById('group-table-view').dataset.group === 'hub-inbox:saved' ? [...document.querySelectorAll('#group-table-view .saved-ledger .sl-row')].map(r => r.textContent.replace(/\\s+/g, ' ').trim()).sort() : [],
            needs: document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' ? [...document.querySelectorAll('#group-table-view .nl-row')].map(b => b.textContent.replace(/\\s+/g, ' ').trim()) : [], needsEmpty: document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && /You’re all caught up/.test(document.getElementById('group-table-view').textContent),
            navActive: document.querySelector('.top-nav-tab.active') && document.querySelector('.top-nav-tab.active').dataset.arg, tabs, navBadge: (document.getElementById('nav-tab-hub-inbox-badge') || {}).textContent || '', navLabel: document.getElementById('nav-tab-hub-inbox').getAttribute('aria-label'),
            dockShown: !!dock && getComputedStyle(dock).display !== 'none' && dock.getClientRects().length > 0 && !dock.classList.contains('collapsed') || (!!dock && dock.classList.contains('mobile-panel-overlay')), dockHasSavedTab: vis('agentic-tab-saved'),
            over: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()`);
    let BOARD = ''; // the board this suite makes, taken away again in the finally (#4959)
    const LINK = `[...document.querySelectorAll('#group-table-view .saved-ledger .sl-row .ir-name')].find(l => l.closest('.sl-row').textContent.includes('the real board message'))`; // the saved message's row
    const ALL_ROWS = ['fe-a chat', 'qa-a chat', 'qa-b chat', ("team-a" + __boardRun + " board, by the Orchestrator"), ("team-a" + __boardRun + " board, by the QA Engineer"), ("team-b" + __boardRun + " board, by the QA Engineer")];

    try {
        await Page.enable(); await showTasksTab(Page); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install();
        await coralReady(ev);
        for (const it of (await api('GET', '/api/saved')).body.items) await api('DELETE', `/api/saved/${it.id}`);
        // A board bookmark's author is what the board says wrote the message (#4816): real board messages, written by those names.
        const boardMsg = async (team, from, content) => { const r = await api('POST', `/api/board/${team}/messages`, { subscriber_id: from, content }); assert.ok(r.status < 300, JSON.stringify(r)); return String(r.body.id); };
        const add = async body => { const r = await api('POST', '/api/saved', { agent_type: 'claude', said_at: '2026-10-17T08:00:00Z', ...body }); assert.equal(r.status, 200, JSON.stringify(r)); return r.body; };
        const done = await add({ kind: 'agent', ref: 'qa-a-id', key: hex(2), title: 'QA Alpha', snippet: 'qa-a chat, done', team: "team-a" + __boardRun });
        await add({ kind: 'agent', ref: 'qa-a-id', key: hex(1), title: 'QA Alpha', snippet: 'qa-a chat', team: "team-a" + __boardRun });
        await add({ kind: 'agent', ref: 'fe-a-id', key: hex(3), title: 'FE Alpha', snippet: 'fe-a chat', team: "team-a" + __boardRun });
        await add({ kind: 'agent', ref: 'qa-b-id', key: hex(4), title: 'QA Beta', snippet: 'qa-b chat', team: "team-b" + __boardRun });
        await add({ kind: 'board', ref: "team-a" + __boardRun, key: await boardMsg("team-a" + __boardRun, 'QA Engineer', 'by the QA Engineer'), title: "team-a" + __boardRun, snippet: ("team-a" + __boardRun + " board, by the QA Engineer"), author: 'QA Engineer' });
        await add({ kind: 'board', ref: "team-a" + __boardRun, key: await boardMsg("team-a" + __boardRun, 'Orchestrator', 'by the Orchestrator'), title: "team-a" + __boardRun, snippet: ("team-a" + __boardRun + " board, by the Orchestrator"), author: 'Orchestrator' });
        await add({ kind: 'board', ref: "team-b" + __boardRun, key: await boardMsg("team-b" + __boardRun, 'QA Engineer', "by the QA Engineer, team-b" + __boardRun), title: "team-b" + __boardRun, snippet: ("team-b" + __boardRun + " board, by the QA Engineer"), author: 'QA Engineer' });
        assert.equal((await api('PATCH', `/api/saved/${done.id}`, { done: true })).status, 200);

        const open = async (w, mobile, waiting = ['qa-b-id']) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await ev(`try { localStorage.removeItem('coral-last-place'); } catch {} true`).catch(() => {}); // a fresh browser has no place to reopen (#10057): the scene starts at Home, not where the scene before left off
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); true`); // a fresh browser: the Inbox opens on Needs you
            await ev(`(() => { const jobs = { 'qa-a-id': 'QA Engineer', 'fe-a-id': 'Frontend Dev', 'qa-b-id': 'QA Engineer' }; const waiting = ${JSON.stringify(waiting)};
                const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), board_job_title: jobs[a.session_id] || '', waiting_for_input: waiting.includes(a.session_id), waiting_kind: waiting.includes(a.session_id) ? 'needs_input' : null }); // not a permission: a permission row opens its card in a dialog over the Inbox (#11864, 3a), this suite is about a row that opens the agent
                window.__m.add('QA Alpha', 'A', 4, { sleeping: false, board_project: 'team-a${__boardRun}', session_id: 'qa-a-id' });
                window.__m.add('FE Alpha', 'B', 4, { sleeping: false, board_project: 'team-a${__boardRun}', session_id: 'fe-a-id' });
                window.__m.add('QA Beta', 'C', 4, { sleeping: false, board_project: 'team-b${__boardRun}', session_id: 'qa-b-id' });
                return true; })()`);
            await settle(`(window.__qaState && window.__qaState.liveSessions || []).length === 3`, 'three agents in the live list');
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
        };
        const rowsShown = (heading, label) => settle(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:saved' && document.getElementById('group-table-view').getClientRects().length > 0 && document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length > 0`, label); // on screen, not only drawn

        for (const [dev, w, mobile] of [['desktop', 1280, false], ['phone', 390, true]]) {
            console.log(dev);
            await open(w, mobile);
            await settle(`document.getElementById('nav-tab-hub-inbox-badge').textContent === '1'`, 'the waiting badge');
            let s = await state();
            check(`${dev}: the Inbox tab is on a plain local Coral, the first tab, with the number waiting (1) and says so`, s.tabs.slice(0, 2).join() === 'hub-inbox,agents' && s.navBadge === '1' && s.navLabel === 'Inbox, 1 waiting for input', JSON.stringify([s.tabs, s.navBadge, s.navLabel]));
            check(`${dev}: and no Saved tab of its own`, !s.tabs.includes('saved'), JSON.stringify(s.tabs));

            // the Inbox, from the nav tab (a click, or the phone's dropdown)
            if (mobile) {
                await ev(`document.getElementById('nav-select').click(); true`);
                await settle(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, 'Inbox in the view dropdown');
                const item = await ev(`(() => { const b = document.querySelector('#nav-more-menu [data-arg="hub-inbox"]'); return { text: b.textContent.trim(), badge: (b.querySelector('.nav-tab-badge') || {}).textContent || '' }; })()`);
                check('phone: the view dropdown lists Inbox, with the number waiting', /Inbox/.test(item.text) && item.badge === '1', JSON.stringify(item));
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
                await settle(`!!document.querySelector('#mobile-inbox-list .sidebar-pane') && document.getElementById('inbox-view').dataset.phoneItem !== 'true'`, 'the phone list of the Inbox'); // the phone opens on the list; a group's name opens its table
                await ev(tabBtn('needs'));
            } else {
                await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            }
            await settle(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && document.getElementById('group-table-view').getClientRects().length > 0`, 'the Inbox, on Needs you');
            s = await state();
            check(`${dev}: the Inbox opens on its Needs you tab, and Saved for later is not on screen`, s.inbox && s.local && !s.saved, JSON.stringify([s.inbox, s.local, s.saved]));
            await ev(tabBtn('saved'));
            await rowsShown('All saved', 'the Inbox with Saved');
            s = await state();
            check(`${dev}: the Inbox is the dashboard's own (no frame): Saved lists all six open items`, s.inbox && s.local && !s.frame && s.rows.length === ALL_ROWS.length && ALL_ROWS.every(r => s.rows.some(x => x.includes(r))) && s.uiIn === 'agentic-panel-saved', JSON.stringify([s.inbox, s.local, s.frame, s.rows.length, s.uiIn]));
            check(`${dev}: there is no right-hand panel and the page does not scroll sideways`, !s.dockShown && !s.dockHasSavedTab && s.over <= 0, JSON.stringify([s.dockShown, s.dockHasSavedTab, s.over]));
            await shot(`inbox-local-${dev}`);
            // Needs you opens the agent
            await ev(tabBtn('needs'));
            await settle(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && document.getElementById('group-table-view').getClientRects().length > 0`, 'Needs you');
            s = await state();
            check(`${dev}: Needs you lists the waiting agent, and the folder counts it`, s.needs.length === 1 && /QA Beta/.test(s.needs[0]) && (await ev(`document.querySelector('#inbox-nav-list .view-list-item[data-key="needs"] .view-list-count').textContent`)) === '1', JSON.stringify(s.needs));
            await shot(`inbox-local-needs-${dev}`);
            await ev(`Promise.resolve(window.selectLiveSession('qa-a', 'claude', 'qa-a-id')).then(() => true)`); await settle(`window.T && T.state.currentSession && T.state.currentSession.session_id === 'qa-a-id'`, 'another agent open first'); // the highlight must follow the Needs you row, not stay on this one (#10273)
            await ev(tabBtn('needs'));
            await settle(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && document.getElementById('group-table-view').getClientRects().length > 0`, 'Needs you again');
            await ev(`document.querySelector('#group-table-view .nl-row').click(); true`);
            await settle(`window.T && T.state.currentSession && T.state.currentSession.session_id === 'qa-b-id' && document.querySelector('.top-nav-tab.active').dataset.arg === 'agents'`, 'the waiting agent opened');
            check(`${dev}: a Needs you row opens that agent (the Agents tab, the agent selected)`, true);
            if (!mobile) {
                // Teams is the desktop list: open the selected team's roster before checking its agent highlight (#27886).
                await settle(`!!document.querySelector('.sidebar .desktop-team-row.is-selected .desktop-team-fold')`, 'the selected team');
                await ev(`document.querySelector('.sidebar .desktop-team-row.is-selected .desktop-team-fold[aria-expanded="false"]')?.click(); true`);
                await settle(`!!document.querySelector('.sidebar .desktop-team-agents .session-group-item.list-row-current')?.getClientRects().length`, 'a highlighted roster row');
                const cur = await ev(`[...document.querySelectorAll('.sidebar .desktop-team-agents .session-group-item.list-row-current, .sidebar .desktop-team-agents .session-group-item.active')].filter(e => e.getClientRects().length).map(e => e.dataset.sessionId || e.textContent.trim().slice(0, 20))`);
                check(`${dev}: the open agent's roster row is the highlighted one, only that one (#10273)`, cur.length === 1 && /qa-b-id|QA Beta/.test(cur[0]), JSON.stringify(cur));
            } // a phone's list is the page itself: no row is on screen beside an open chat
            await ev(`window.selectLiveSession('', '', '', 'local'); true`);

            // the Inbox's Saved folder, from home; Escape does nothing there (task #26608: the Inbox is a page, not a layer)
            await ev(`window.switchNavTab('agents'); true`);
            await settle(`document.querySelector('.top-nav-tab.active').dataset.arg === 'agents'`, 'home');
            await openSavedFolder(ev);
            await rowsShown('All saved', 'the Inbox at Saved');
            s = await state();
            check(`${dev}: home: the Inbox's Saved folder is the Inbox at Saved for later, the Inbox tab current`, s.inbox && s.saved && s.navActive === 'hub-inbox' && s.heading === 'Saved', JSON.stringify([s.inbox, s.saved, s.navActive]));
            await ev(`document.activeElement && document.activeElement.blur(); true`);
            await key('Escape', 27);
            await ev(framesJs(6));
            s = await state();
            check(`${dev}: Escape on the Inbox's Saved table stays on the Inbox`, s.inbox && s.saved && s.navActive === 'hub-inbox', JSON.stringify([s.inbox, s.saved, s.navActive]));
            await ev(`window.switchNavTab('agents'); true`);
        }

        // Open board from the page: the board opens at the message, "Back to Saved" returns to the Inbox, Remove stays on it
        console.log('open and back');
        BOARD = 'inbox-local-' + Date.now().toString(36);
        const post = await api('POST', `/api/board/${BOARD}/messages`, { subscriber_id: 'sv-dev', content: 'the message to go back to' });
        assert.ok(post.status < 300, JSON.stringify(post));
        const msgId = String(post.body.id);
        await add({ kind: 'board', ref: BOARD, key: msgId, title: BOARD, snippet: 'the real board message', author: 'sv-dev' });
        await open(1280, false);
        await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
        await ev(tabBtn('saved'));
        await rowsShown('Saved', 'the Saved table');
        await ev(`${LINK}.click(); true`);
        await settle(`!!document.querySelector('#inbox-page .item-bar .btn-primary:not([disabled])')`, 'the message page with its Open button');
        await ev(`document.querySelector('#inbox-page .item-bar .btn-primary').click(); true`); // Open board, the bar's primary
        await settle(`!!document.getElementById('saved-jumpbar') && !!document.querySelector('#mb-messages [data-message-id="${msgId}"]')`, 'the board open at the message with the jump bar');
        let s = await state();
        check('Open board from the Inbox: the board is on screen at the message, the Inbox is not', !s.inbox && (await ev(`!!document.querySelector('#mb-messages .saved-jump, #mb-messages .chat-search-target')`)), JSON.stringify([s.inbox, s.navActive]));
        await ev(`document.querySelector('#saved-jumpbar .btn').click(); true`);
        await rowsShown('All saved', 'back on the Inbox');
        s = await state();
        check('"Back to Saved" returns to the Inbox (everything), not to a scoped list in the sidebar', s.inbox && s.navActive === 'hub-inbox' && s.uiIn === 'agentic-panel-saved' && s.heading === 'Saved' && s.rows.length === 7, JSON.stringify([s.inbox, s.navActive, s.uiIn, s.heading, s.rows.length]));
        // the More menu on a saved item (#6580): a named disclosure, Remove inside it as a menu item, Escape back to its button, Tab or a click elsewhere closes it
        // the More menu on a saved message's page (#6580): a named disclosure, Remove inside it as a menu item, Escape back to its button, Tab or a click elsewhere closes it
        await ev(`${LINK}.click(); true`);
        await settle(`!!document.querySelector('#inbox-page .wf-more')`, 'the message page');
        const more = () => ev(`(() => { const li = document.getElementById('inbox-page'), b = li.querySelector('.wf-more > .btn'), m = li.querySelector('.wf-more-menu'), a = document.activeElement;
            return { name: b.getAttribute('aria-label'), expanded: b.getAttribute('aria-expanded'), hasPopup: b.getAttribute('aria-haspopup'), controls: b.getAttribute('aria-controls') === m.id, shown: !m.hidden && m.getClientRects().length > 0, role: m.getAttribute('role'),
                item: m.querySelector('[role=menuitem]').textContent, onToggle: a === b, onItem: a === m.querySelector('[role=menuitem]'), visibleRemove: [...li.querySelectorAll('.item-bar > .btn')].some(x => /Remove/.test(x.textContent)) || (!m.hidden && m.getClientRects().length > 0) }; })()`);
        let mm = await more();
        check('a saved message\'s page shows More, and Remove is not on screen until More is opened', mm.expanded === 'false' && !mm.shown && !mm.visibleRemove && /^More actions for /.test(mm.name) && mm.hasPopup === 'menu' && mm.controls && mm.role === 'menu', JSON.stringify(mm));
        await ev(`document.querySelector('#inbox-page .wf-more > .btn').focus(); true`);
        await ev(`document.querySelector('#inbox-page .wf-more > .btn').click(); true`); // (a button's Enter is a click)
        mm = await more();
        check('More opens its menu with Remove from saved focused (aria-expanded true)', mm.expanded === 'true' && mm.shown && mm.onItem && mm.item === 'Remove from saved', JSON.stringify(mm));
        await key('Escape', 27);
        mm = await more();
        check('Escape closes the menu and returns to the More button', mm.expanded === 'false' && !mm.shown && mm.onToggle, JSON.stringify(mm));
        await ev(`document.querySelector('#inbox-page .wf-more > .btn').click(); true`); await key('Tab', 9);
        mm = await more();
        check('Tab out of the menu closes it', mm.expanded === 'false' && !mm.shown && !mm.onItem, JSON.stringify(mm));
        await ev(`document.querySelector('#inbox-page .wf-more > .btn').click(); true`);
        await ev(`document.querySelector('#inbox-page .item-meta').click(); true`);
        mm = await more();
        check('a click elsewhere closes it', mm.expanded === 'false' && !mm.shown, JSON.stringify(mm));
        await ev(`document.querySelector('#inbox-page .wf-more > .btn').click(); true`);
        await ev(`document.querySelector('#inbox-page .wf-more-menu .menu-item').click(); true`);

        await settle(`document.getElementById('group-table-view').getClientRects().length > 0 && document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 6`, 'a removal in the Inbox');
        s = await state();
        check('Remove in the Inbox removes the item and stays on it', s.inbox, JSON.stringify([s.inbox]));

        // nothing waiting: Needs you says so
        console.log('nothing waiting');
        await open(1280, false, []);
        await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
        await ev(tabBtn('needs'));
        await settle(`/You’re all caught up/.test(document.getElementById('group-table-view').textContent) && document.getElementById('group-table-view').getClientRects().length > 0`, 'the empty line');
        await settle(`/permission prompts appear here\\.( Tasks assigned to you live under Tasks\\.)?$/.test((document.querySelector('#group-table-view .empty-state-hint') || {}).textContent || '')`, 'the hint under the empty line'); // the line is drawn first and the hint a frame later on a loaded machine (1 run in 30): wait for it, bounded, as for the line (#14786)
        check('and says what puts something there (a hint under the line, as Tasks and Saved have)', await ev(`/permission prompts appear here\.( Tasks assigned to you live under Tasks\.)?$/.test((document.querySelector('#group-table-view .empty-state-hint') || {}).textContent || '')`), await ev(`(document.querySelector('#group-table-view .empty-state-hint') || {}).textContent || ''`));
        await ev(tabBtn('goals'));
        await settle(`/No goals yet/.test(document.getElementById('group-table-view').textContent)`, 'the Goals empty line'); // the compact Goals mock v5's empty state (task #23923): "No goals yet. A goal says what the team is for…" and New goal
        check('an empty Goals says where one is made (its New goal button, the mock v5 empty state)', await ev(`[...document.querySelectorAll('#group-table-view .empty-state button')].some(b => b.textContent.trim() === 'New goal' && b.getClientRects().length)`), await ev(`(document.querySelector('#group-table-view .empty-state') || {}).textContent || ''`));
        await ev(tabBtn('needs'));
        await settle(`/You’re all caught up/.test(document.getElementById('group-table-view').textContent)`, 'Needs you again');
        s = await state();
        check('with nothing waiting Needs you says so, the badge is empty, Saved for later still lists everything', s.needsEmpty && s.needs.length === 0 && s.navBadge === '' && s.navLabel === null, JSON.stringify([s.needsEmpty, s.needs, s.navBadge, s.navLabel]));

        // The Inbox's Saved folder is always the global one (#4905); the dock's Saved tab keeps the scope of the page
        console.log('scoped pages');
        const openDockSaved = () => ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'saved.js'); await m.openSaved(); return true; })()`);
        await open(1280, false);
        await ev(`window.selectLiveSession('QA Alpha', 'claude', 'qa-a-id', 'local'); true`);
        await openSavedFolder(ev);
        await settle(`document.getElementById('group-table-view').getClientRects().length > 0 && document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 6`, 'the Inbox at everything');
        s = await state();
        check('an agent\'s page: the Inbox\'s Saved folder is all of it', s.inbox && s.saved && s.uiIn === 'agentic-panel-saved' && s.navActive === 'hub-inbox' && s.heading === 'Saved' && s.rows.length === ALL_ROWS.length && ALL_ROWS.every(r => s.rows.some(x => x.includes(r))), JSON.stringify([s.inbox, s.uiIn, s.navActive, s.heading, s.rows]));
        await shot('inbox-from-agent-desktop');
        await ev(`window.switchNavTab('agents'); true`);   // leaving the Inbox shows the agent's page again
        await settle(`document.querySelector('.top-nav-tab.active')?.dataset.arg === 'agents' && !document.getElementById('nav-tab-hub-inbox').classList.contains('active')`, 'back on the agent');
        check('leaving the Inbox goes back to the agent\'s page', (await ev(`document.getElementById('session-name')?.textContent || ''`)).includes('QA Alpha'), await ev(`document.getElementById('session-name')?.textContent || ''`));
        await openDockSaved();
        await settle(`document.getElementById('saved-ui').getAttribute('aria-label') === 'Saved: QA Alpha' && document.querySelectorAll('#saved-table tbody tr').length > 0`, 'the agent panel');
        s = await state();
        check('the dock\'s Saved tab on the same page is still the agent\'s: scoped, in the right sidebar', !s.inbox && s.uiIn === 'agentic-panel-saved' && s.dockShown && s.dockHeading === 'Saved: QA Alpha' && JSON.stringify(s.dockRows) === JSON.stringify(['qa-a chat', ("team-a" + __boardRun + " board, by the QA Engineer")]), JSON.stringify([s.inbox, s.uiIn, s.dockShown, s.dockHeading, s.dockRows]));
        await settle(`document.getElementById('nav-tab-hub-inbox-badge')?.textContent === '1' && document.getElementById('saved-tab-count')?.textContent === '2'`, 'the Inbox tab badge and the Saved tab count'); s = await state(); // the counts arrive after the panel is drawn: wait for them (#15947)
        check('its tab says 2, and the Inbox tab counts the agents waiting (1)', s.navBadge === '1' && (await ev(`document.getElementById('saved-tab-count').textContent`)) === '2', JSON.stringify([s.navBadge]));
        await shot('inbox-scoped-agent-desktop');
        await ev(`Promise.resolve(window.openTeamPage('team-a${__boardRun}')).then(() => true)`); // (the team page is a lazy module: the first call loads it, so wait for it)
        await openSavedFolder(ev);
        await settle(`document.getElementById('group-table-view').getClientRects().length > 0 && document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 6`, 'the Inbox at everything, from a team');
        s = await state();
        check('a team\'s page: the Inbox\'s Saved folder is everything too', s.inbox && s.uiIn === 'agentic-panel-saved' && s.heading === 'Saved' && s.rows.length === 6, JSON.stringify([s.inbox, s.uiIn, s.heading, s.rows.length]));
        await ev(`window.switchNavTab('agents'); true`);
        await settle(`!document.getElementById('nav-tab-hub-inbox').classList.contains('active')`, 'back on the team page');
        await ev(`window.exitTeamPage({ force: true }); window.selectLiveSession('', '', '', 'local'); true`);
        // from the Inbox, then an agent: the list is in the sidebar again
        await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
        await ev(tabBtn('saved'));
        await rowsShown('All saved', 'the Inbox');
        await ev(`window.switchNavTab('agents'); window.selectLiveSession('FE Alpha', 'claude', 'fe-a-id', 'local'); true`);
        await openDockSaved();
        await settle(`document.getElementById('saved-ui').getAttribute('aria-label') === 'Saved: FE Alpha' && document.querySelectorAll('#saved-table tbody tr').length === 1`, 'the next agent');
        s = await state();
        check('after the Inbox, an agent\'s panel has the list again (it was moved back)', s.uiIn === 'agentic-panel-saved' && s.dockShown && s.dockRows.join() === 'fe-a chat', JSON.stringify([s.uiIn, s.dockShown, s.dockRows]));
    } catch (e) {
        console.error(e && e.stack || e);
        results.push(false);
    } finally {
        await require('./helpers/saved_cleanup').clearSaved(api).catch(() => {}); // the bookmarks this suite saved are taken off again (#4916)
        await removeBoards(ev, [BOARD, "team-a" + __boardRun, "team-b" + __boardRun]);
        try { await restoreLaunchNotice(ev); } catch (_) {}
        try { await client.close(); } catch (_) {}
    }
    const failed = results.filter(r => !r).length;
    console.log(failed ? `${failed} FAILED` : `PASS inbox local: ${results.length} checks`);
    process.exitCode = failed ? 1 : 0;
})();
