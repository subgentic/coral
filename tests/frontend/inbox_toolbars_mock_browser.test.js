// Task #22678 (UI/UX's sweep, task #22672, inbox mock v4): the Needs you and Goals toolbars are the mock's.
// Needs you (Waiting on you): its Waiting tabs in the title slot, search, "Group by goal", "Show tasks", "Kind: All" saying its value, then Filters at the right edge (task #22925: Filters
//   is in one spot on every Inbox view, the Orchestrator's ruling; mock v4 had Kind at the far right). The All/Unread/Questions chips are gone: Unread and Questions are in Kind.
//   Intended differences (Orchestrator's rulings): the Waiting on you / Waiting on an agent tabs stay (navigation); the Filters icon stays, left of Kind, as on Activity (task #22621); no robot. Collapse all / Expand all follows Filters when the list folds (the Operator, task #24045).
// Goals: #23923 G1 replaces the older toolbar with state chips, New goal and Filters in one compact row.
// Search and View (Nested or Flat tasks) are secondary controls inside Filters; Collapse all is the Inbox's one icon just left of Filters (task #24045).
// State, Team and Driver remain the first filter fields; no robot. This follows the approved compact Goals mock and #305183.
// Group by and Show tasks are the mock's .tb-btn: no chevron, the search's 13 px words (the type scale has no 12.5). Every control is 32 px at a mouse and 44 px on a phone. A web page's kind icon is the mock's document with </> (the shared icon map).
// Walked at 1280 dark, 1280 light and 390 dark against the isolated dev server; CORAL_SCREENSHOT_DIR saves a shot of each toolbar.
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { pickGoalView } = require('./helpers/goal_state_menu');
const BASE = require('./test_base').BASE;

const TEAM = 'tbmock-' + Date.now().toString(36);
const GOALS = [
    { id: 104, board_id: TEAM, title: 'Checkout flow refresh for Q4 launch', outcome: 'Checkout is live', state: 'active', driver: 'Orchestrator', updated_at: '2026-10-25T10:00:00Z', rollup: { done: 3, active: 1, blocked: 0, queued: 1 } },
    { id: 108, board_id: TEAM, title: 'Offline draft sync for mobile app', outcome: 'Offline edits merge', state: 'active', driver: 'Orchestrator', updated_at: '2026-10-24T10:00:00Z', rollup: { done: 2, active: 1, blocked: 0, queued: 1 } },
    { id: 97, board_id: TEAM, title: 'Usage alerts and billing webhooks', outcome: 'Alerts are live', state: 'blocked', driver: 'Orchestrator', updated_at: '2026-10-23T10:00:00Z', rollup: { done: 2, active: 0, blocked: 1, queued: 0 } },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    // The toolbar's visible controls, left to right on its first line, with their words, height, edges and font.
    const controls = () => ev(`(() => { const row = document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-search-row'); if (!row) return null; const rr = row.getBoundingClientRect();
        const vis = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[hidden], .list-bar-menu, .inbox-needs-tabs, .skip-link');
        const list = [...row.querySelectorAll('input[type=search], button, select')].filter(vis).map(c => { const b = c.getBoundingClientRect(), cs = getComputedStyle(c);
            let t = c.innerText; c.querySelectorAll('.material-icons').forEach(i => { t = t.replace(i.innerText, ''); }); // the words on screen: a hidden span and an icon's ligature are not words
            return { name: c.matches('input') ? 'search' : t.replace(/\\s+/g, ' ').trim(), aria: c.getAttribute('aria-label') || '', cls: String(c.className), h: Math.round(b.height * 10) / 10, top: Math.round(b.top), left: Math.round(b.left), right: Math.round(b.right), font: cs.fontSize, chevron: [...c.querySelectorAll('.material-icons')].some(i => i.getClientRects().length && /expand_more/.test(i.textContent)) }; });
        return { rowRight: Math.round(rr.right), list: list.sort((a, b) => a.top - b.top || a.left - b.left), chips: [...row.querySelectorAll('.team-tb-pills')].some(vis), robot: [...document.querySelectorAll('#group-table-view .inbox-folder-toolbar .agent-copy, #group-table-view .inbox-folder-toolbar .inbox-copy-for-agent')].some(vis),
            foldAll: [...row.querySelectorAll('.inbox-fold-all')].some(vis), over: document.documentElement.scrollWidth - innerWidth }; })()`);
    const tall = mobile => mobile ? 44 : 32;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile, theme] of [['1280-dark', 1280, 900, false, 'dark'], ['1280-light', 1280, 900, false, 'light'], ['390-dark', 390, 844, true, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
            await ev(`fetch('/api/board/${TEAM}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'UI/UX', job_title: 'Designer' }) }).then(r => r.status)`);
            await ev(`(() => { ['coral-inbox-needs-filters', 'coral-inbox-goals-filters', 'coral-goals-flat', 'coral-inbox-needs-tab'].forEach(k => localStorage.removeItem(k)); localStorage.setItem('coral-inbox-group-mode', 'goal');
                const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0'), made = n => new Date(Date.now() - n * 3600000).toISOString();
                const file = (n, name, type, tags) => ({ id: hex(n), name, media_type: type, size: 30, created_at: made(n), source: 'upload', available: true, tags, uri: 'coral://artifacts/' + hex(n), produced_by: 'UI Designer', version: 1 });
                const arts = [file(1, 'checkout-mock-v3.html', 'text/html', ['for review']), file(2, 'empty-cart-copy.md', 'text/markdown', ['for review', 'read'])];
                const goals = ${JSON.stringify(GOALS)};
                window.fetch = (url, opts = {}) => { const p = new URL(String(url), location.href);
                    if (p.pathname === '/api/team-artifacts') return json(window.__reviewFixturePage(p, location.href, { '${TEAM}': arts }));
                    if (p.pathname === '/api/board/${TEAM}/artifacts') return json({ project: '${TEAM}', artifacts: arts, has_more: false });
                    if (p.pathname === '/api/operator-asks') return json([{ board: '${TEAM}', board_label: 'harbor-web', kind: 'ask', id: 61, asker: 'Orchestrator', text: '@Operator Keep guest checkout enabled on the new mobile drawer?', at: new Date(Date.now() - 14 * 60000).toISOString() }]);
                    if (/^\\/api\\/goals$/.test(p.pathname)) { const states = p.searchParams.get('state'); return json({ goals: goals.filter(g => states ? states.split(',').includes(g.state) : !['done', 'dropped'].includes(g.state)) }); }
                    return original(url, opts); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            const S = `(window.__coralStatic || '/static/')`;

            // ── Needs you, Waiting on you ──
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 3 && !!document.querySelector('#group-table-view .inbox-kind-control')`, `${label}: Needs you is listed with its toolbar`, 15000);
            if (mobile) { await ev(`document.getElementById('top-phone-bar')?.querySelector('.nl-phone-summary')?._toggleTools?.(); true`); await waitFor(`!!document.querySelector('#group-table-view .needs-ledger.nl-tools-open') || [...document.querySelectorAll('#group-table-view .inbox-kind-control > button')].some(b => b.getClientRects().length)`, `${label}: the phone's toolbar opens`, 5000).catch(() => {}); }
            const needs = await controls();
            const words = needs.list.map(c => c.name);
            assert.ok(!needs.chips, `${label}: the All/Unread/Questions chips are gone: ${JSON.stringify(words)}`);
            assert.ok(!needs.robot, `${label}: Waiting on you has no robot (the Orchestrator's ruling): ${JSON.stringify(needs.list.map(c => c.aria || c.name))}`);
            const kind = needs.list.find(c => /^Kind:/.test(c.name));
            assert.equal(kind?.name, 'Kind: All', `${label}: Kind says its value, "Kind: All": ${JSON.stringify(words)}`);
            const order = words.map(t => t === 'search' ? 'search' : (t === 'Group by goal' || /^Group( by)?:/.test(t)) ? 'group' : (t === 'Show tasks' || /^Tasks:/.test(t)) ? 'tasks' : /Filters/.test(t) ? 'filters' : /^Kind:/.test(t) ? 'kind' : t);
            if (!mobile) {
                assert.deepEqual(order, ['search', 'group', 'tasks', 'kind', 'filters'], `${label}: search, Group by, Show tasks, Kind, then Filters (task #22925): ${JSON.stringify(words)}`);
                const filt = needs.list.find(c => /Filters/.test(c.name)); assert.ok(filt.right <= needs.rowRight + 2 && filt.left > needs.list.find(c => c.name === 'search').right, `${label}: Filters follows the controls, left-aligned, on the search's row (task #23103): ${JSON.stringify({ filt, rowRight: needs.rowRight })}`);
                assert.ok(new Set(needs.list.map(c => c.top)).size === 1, `${label}: one line of controls: ${JSON.stringify(needs.list)}`);
            } else assert.ok(['group', 'kind'].every(k => order.includes(k)), `${label}: the phone's toolbar has Group by and Kind: ${JSON.stringify(words)}`);
            for (const c of needs.list) assert.ok(Math.abs(c.h - tall(mobile)) < 0.6, `${label}: ${c.name} is ${tall(mobile)} px tall: ${JSON.stringify(c)}`);
            for (const c of needs.list.filter(c => /^(Group by|Show tasks):/.test(c.name))) assert.ok(!c.chevron && (mobile || c.font === needs.list.find(x => x.name === 'search').font), `${label}: ${c.name} is the mock's select style (.tb-btn: no chevron; the type scale has no 12.5 px, so the bar's own 13 px, --fs-md, as the search): ${JSON.stringify(c)}`);
            assert.ok(needs.over <= 0, `${label}: no sideways scroll (${needs.over} px)`);
            const glyph = await ev(`(() => { const r = [...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes('checkout-mock-v3.html')); const svg = r && r.querySelector(':scope > .ir-kind svg'); return svg ? [...svg.querySelectorAll('path')].map(p => p.getAttribute('d')).join(' ') + (svg.querySelector('rect') ? ' rect' : '') : null; })()`);
            assert.ok(glyph && glyph.startsWith('M14 3H7') && glyph.includes('M10.5 13l-2 2') && !glyph.includes('rect'), `${label}: a web page's icon is the mock's document with </>, not a window: ${glyph}`);
            await shot(`toolbars-needs-${label}`);
            // Kind holds Unread: the list keeps the unread rows only, and the button says so
            await ev(`document.querySelector('#group-table-view .inbox-kind-control > button').click(); true`);
            await waitFor(`[...document.querySelectorAll('#group-table-view .inbox-kind-control [role=menuitemcheckbox], #group-table-view .inbox-kind-control [role=menuitem]')].some(b => b.getClientRects().length && /^Unread/.test(b.textContent.trim()))`, `${label}: Kind's menu has Unread`, 5000);
            const items = await ev(`[...document.querySelectorAll('#group-table-view .inbox-kind-control [role=menuitemcheckbox], #group-table-view .inbox-kind-control [role=menuitem]')].map(b => b.textContent.replace(/\\s+/g, ' ').trim())`);
            assert.ok(items[0] === 'All' && /^Unread 2$/.test(items[1]) && items.some(t => /^Question/.test(t)), `${label}: Kind lists All, Unread with its count, then the kinds (Questions among them): ${JSON.stringify(items)}`);
            await ev(`[...document.querySelectorAll('#group-table-view .inbox-kind-control [role=menuitemcheckbox], #group-table-view .inbox-kind-control [role=menuitem]')].find(b => /^Unread/.test(b.textContent.trim())).click(); true`);
            await waitFor(`document.querySelector('#group-table-view .inbox-kind-control > button')?.textContent.trim() === 'Kind: Unread' && ![...document.querySelectorAll('#group-table-view .nl-row')].some(r => r.textContent.includes('empty-cart-copy.md'))`, `${label}: Kind: Unread lists the unread rows only`, 5000);
            await ev(`document.querySelector('#group-table-view .inbox-kind-control > button').click(); true`);
            await ev(`[...document.querySelectorAll('#group-table-view .inbox-kind-control [role=menuitemcheckbox], #group-table-view .inbox-kind-control [role=menuitem]')].find(b => b.textContent.trim() === 'All')?.click(); true`);

            // ── Goals ──
            if (mobile) await ev(`(() => { const s = document.querySelector('.view-list select'); if (s) { s.value = 'goals'; s.dispatchEvent(new Event('change', { bubbles: true })); } else document.querySelector('.view-list-item[data-key="goals"]')?.click(); return true; })()`);
            else await ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`);
            await waitFor(`document.querySelectorAll('.goal-decision-title').length >= 2 && !!document.querySelector('#group-table-view .goals-view-switch')`, `${label}: the goals and their toolbar`, 15000);
            const goals = await controls();
            const gw = goals.list.map(c => c.name);
            assert.ok(!goals.robot, `${label}: Goals has no robot: ${JSON.stringify(gw)}`);
            assert.ok(goals.list.filter(c => /^Goal state: Active$/.test(c.aria || '')).length === 1 && goals.list.some(c => /Filters/.test(c.aria) && /list-bar-toggle/.test(c.cls)), `${label}: one State menu (task #24554: the six state chips are the one filter menu, Goal state: Active); the list bar's Filters button is on the bar (task #22888): ${JSON.stringify(goals.list.map(c => c.aria || c.name))}`);
            // #23923 G1 supersedes the older search/View/fold toolbar mock:
            // the compact row exposes states, New goal and Filters; View and fold stay inside Filters.
            // Task #26570: the search is always on the row, like Artifacts, Activity and Teams.
            assert.ok(!gw.some(t => /^View:|^(Collapse|Expand) all$/.test(t)), `${label}: secondary controls are inside Filters: ${JSON.stringify(gw)}`);
            if (!mobile) assert.ok(gw.includes('search'), `${label}: the Goals search is on the row (task #26570): ${JSON.stringify(gw)}`);
            assert.deepEqual(await ev(`[...document.querySelectorAll('#group-table-view .gc-states [role=menuitemcheckbox]')].map(b => (b.querySelector('.more-item-label') || b).textContent.trim())`), ['All', 'Active', 'Blocked', 'Backlog', 'Done', 'Dropped'], `${label}: compact row exposes the six state choices`);
            assert.ok(goals.list.some(c => /New goal/.test(c.name) || /^\+$|^add$/.test(c.name)), `${label}: New goal remains directly available`);
            assert.ok(goals.over <= 0, `${label}: no sideways scroll (${goals.over} px)`);
            await shot(`toolbars-goals-${label}`);
            // Filters opens the panel: State, then the other filters (task #22888)
            await ev(`document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-toggle').click(); true`);
            await waitFor(`document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-toggle').getAttribute('aria-expanded') === 'true'`, `${label}: Filters opens its panel`, 5000);
            // The panel and the icon after Filters are drawn in the frames after aria-expanded flips (the same shape as task #25759's inbox_fold_all): wait for them, then assert
            const filtersShown = `(() => { try { const panel = document.querySelector('#group-table-view .list-bar-menu'), view = panel.querySelector('.goals-view-switch'), search = document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-search-row input[type=search]'), fold = document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-search-row .inbox-fold-all:has(+ .list-bar-toggle)'); return !!search && [view, fold, ...(${mobile} ? [] : [search])].every(e => e && e.getClientRects().length) && /^View: Nested/.test(view.textContent.trim()) && !panel.querySelector('.inbox-fold-all') && !panel.querySelector('input[type=search]'); } catch (e) { return false; } })()`;
            await waitFor(filtersShown, `${label}: Filters exposes the named View, the search stays on the row (task #26570; on a phone the top bar's pill stands in for it, #13591); Collapse all is the icon after Filters (task #24045)`, 5000);
            assert.ok(await ev(filtersShown),  `${label}: Filters exposes the named View, the search stays on the row (task #26570; on a phone the top bar's pill stands in for it, #13591); Collapse all is the icon after Filters (task #24045)`);
            const fields = await ev(`[...document.querySelectorAll('#group-table-view .inbox-folder-toolbar .list-bar-menu > .list-bar-field')].filter(f => f.getClientRects().length).map(f => f.querySelector('.list-bar-field-label')?.textContent.trim() || '')`);
            assert.deepEqual(fields.slice(0, 2), ['Team', 'Driver'], `${label}: the panel has the other filters; State is the row's one menu (task #24554): ${JSON.stringify(fields)}`);
            assert.ok(await ev(`/Active/.test(document.querySelector('#group-table-view .gc-states.filter-menu > button')?.textContent || '')`), `${label}: State opens on Active in the row's menu (task #24554)`);
            await shot(`toolbars-goals-panel-${label}`);
            await ev(`document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-toggle').click(); true`);
            // View's own menu switches to Flat tasks, and View says it
            await pickGoalView(ev, waitFor, 'flat');
            assert.ok(/^View: Flat/.test(await ev(`document.querySelector('#group-table-view .goals-view-switch').textContent.trim()`)), `${label}: View says Flat tasks`);
            await pickGoalView(ev, waitFor, 'nested');
        }
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
    console.log('inbox_toolbars_mock_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
