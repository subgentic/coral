const {pickGoalState}=require('./helpers/goal_state_menu');
const { POPULATED_CHAT_COUNTS } = require('./helpers/populated_chat_counts');
// The Inbox's Goals folder has the shared list toolbar (#8596, goal #62; UI/UX #8589 section 9): the search box, the Filters icon in the same row to its right, the state pills, and in the Filters panel Team, Driver,
// Updated since and Sort, the chips of what is on and "N on" on the icon; the filters are kept in the browser per folder; the folder list (the sidebar) is not touched. At 1280 and at 390, where the pills are one
// select and the search keeps at least 10rem. The goals are stood in at GET /api/goals. Drives Chrome over CDP against the isolated dev server.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { FOLDER_ROWS } = require('./helpers/folder_rows');
const { assertCountPill } = require('./helpers/count_pill');

const GOALS = [
    { id: 1, board_id: 'team-a', title: 'Ship the importer', outcome: 'Importer is live', state: 'active', driver: 'Orchestrator', updated_at: '2026-10-20T10:00:00Z', rollup: { done: 2, active: 1, blocked: 0, queued: 1 } },
    { id: 2, board_id: 'team-a', title: 'Cut the cold start', outcome: 'Start under 2 s', state: 'blocked', driver: 'Backend Dev', updated_at: '2026-10-22T10:00:00Z', rollup: { done: 0, active: 0, blocked: 2, queued: 0 } },
    { id: 3, board_id: 'team-b', title: 'Plan the migration', outcome: 'A plan reviewed', state: 'proposed', driver: 'Orchestrator', updated_at: '2026-10-24T10:00:00Z', rollup: { done: 0, active: 0, blocked: 0, queued: 3 } },
    { id: 4, board_id: 'team-b', title: 'Write the guide', outcome: 'Docs merged', state: 'active', driver: 'Docs Writer', updated_at: '2026-10-25T10:00:00Z', rollup: { done: 1, active: 1, blocked: 0, queued: 0 } },
    { id: 5, board_id: 'team-b', title: 'Close the old board', outcome: 'Old board archived', state: 'done', driver: 'Orchestrator', updated_at: '2026-10-26T10:00:00Z', rollup: { done: 4, active: 0, blocked: 0, queued: 0 } },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const titles = () => ev(`[...document.querySelectorAll('.goal-decision-title')].filter(b => b.getClientRects().length).map(b => b.textContent.replace(/^#\\d+\\s+/, '').trim()).sort()`); // #21846: the decision card has its own title; producer/file labels are not goal titles.
    const folders = async () => (await ev(`${FOLDER_ROWS}.map(r => /^Goals/.test(r) ? r : r.replace(/(?:at least\\s+)?\\d+\\+?|\\+/g, '')).join('|')`)); // the Goals row keeps its count; every other row's count arrives on its own time (a slow runner: Windows), so the check is on the names // the Artifacts count arrives on its own time (after the folder opens, on a slow runner): it is not what this check is about
    const geometry = () => ev(`(() => { const r = document.querySelector('.inbox-folder-toolbar .list-bar-search-row'); if (!r) return null; const q = r.querySelector('input[type=search]'), t = r.querySelector('.list-bar-toggle'); if (!q || !t) return { q: !!q, t: !!t };
        const a = q.getBoundingClientRect(), b = t.getBoundingClientRect(), p = r.querySelector('.team-tb-pills'), s = r.querySelector('.team-tb-select');
        const vis = e => !!e && e.getClientRects().length > 0;
        return { qName: q.getAttribute('aria-label'), sameRow: Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) < 6, right: b.left >= a.right - 1, searchW: Math.round(a.width), pills: vis(p), select: vis(s), toggleName: t.getAttribute('aria-label'), vw: innerWidth, over: document.documentElement.scrollWidth - innerWidth }; })()`);
    const pick = key => pickGoalState(ev,waitFor,key);
    const setField = (id, value) => ev(`(() => { const s = document.getElementById(${JSON.stringify(id)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady('startup', 'liveList', 'settings'); await ev(POPULATED_CHAT_COUNTS);
            await ev(`try { localStorage.removeItem('coral-inbox-goals-filters'); } catch {} true`);
            await ev(`(() => { const R = window.fetch; window.fetch = (u, o) => /\\/api\\/goals(\\?|$)/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({ goals: ${JSON.stringify(GOALS)}.filter(g => { const states = new URL(String(u), location.href).searchParams.get('state'); return states ? states.split(',').includes(g.state) : !['done','dropped'].includes(g.state); }) }), { status: 200, headers: { 'Content-Type': 'application/json' } })) : R(u, o); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('.view-list-item').length > 3 || !!document.querySelector('.view-list select')`, 'the folders', 10000);
            await waitFor(`(rows => /Goals4/.test(rows.join('|')) && ['All chats', 'Teams', 'With notes', 'Starred', 'Active now', 'Archived'].every(n => rows.some(r => r.startsWith(n) && /\\d/.test(r.slice(n.length)))))(${FOLDER_ROWS})`, 'every chat folder shows its count (the first snapshot is taken after they arrive: Windows CI showed them blank before and 0 after)', 15000);
            const before = await folders();
            if (mobile) await ev(`(() => { const s = document.querySelector('.view-list select'); if (s) { s.value = 'goals'; s.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
            else await ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`);
            await waitFor(`document.querySelectorAll('.goal-decision-title').length >= 1 && !!document.querySelector('.inbox-folder-toolbar .gl-state-menu')`, 'the goals and their pills', 10000);
            check(`${label}: ${label === '390' ? 'opening the folder does not put the keyboard on the search box: a phone starts at the first row or the heading (#9985)' : "opening the folder puts the focus on the page's search box, not on the heading"}`, await ev(`(() => { const a = document.activeElement; const inSearch = !!a && a.matches('input[type=search]') && !!a.closest('.inbox-folder-toolbar'); return ${label === '390' ? '!a || !/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)' : 'inSearch'}; })()`), await ev(`document.activeElement && (document.activeElement.id || document.activeElement.className || document.activeElement.tagName)`));
            if (!mobile) check(`${label}: the folder opens on Active, as the team page does (#16371)`, await ev(`document.querySelector('.gl-state-menu>button')?.textContent.includes('Active')`));
            { // task #22573 (Gemini MUST-6): every Goals toolbar control is one height, 32 px on a desktop and 44 px on a phone
                const hs = await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .list-bar-search-row input[type=search], .inbox-folder-toolbar .list-bar-search-row button, .inbox-folder-toolbar .list-bar-search-row select')].filter(c => c.getClientRects().length).map(c => [c.getAttribute('aria-label') || c.textContent.trim().slice(0, 20) || c.className, Math.round(c.getBoundingClientRect().height * 10) / 10])`);
                check(`${label}: every toolbar control is ${mobile ? '44' : '32'} px tall`, hs.length >= 3 && hs.every(([, h]) => Math.abs(h - (mobile ? 44 : 32)) < 0.6), JSON.stringify(hs));
            }
            if (mobile) { // task #22806 (Codex Designer, review #22799, on a build before task #22678): the toolbar and its state selector are inset by the 12 px page gutter as in mock v4; the state selector's left border fell outside x=0
                const box = sel => ev(`[...document.querySelectorAll('${sel}')].filter(c => c.getClientRects().length).map(c => { const r = c.getBoundingClientRect(); return [c.getAttribute('aria-label') || c.textContent.trim().slice(0, 20) || c.className, Math.round(r.left * 10) / 10, Math.round(r.right * 10) / 10]; })`);
                const inside = cs => cs.length > 0 && cs.every(([, l, r]) => l >= 11.5 && r <= w - 11.5);
                const bar = await box('.inbox-folder-toolbar .list-bar-search-row button, .inbox-folder-toolbar .list-bar-search-row select');
                check(`${label}: every toolbar control sits inside the 12 px page gutter (left >= 12, right <= ${w - 12})`, inside(bar), JSON.stringify(bar));
                await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').click(); true`); await settle(250);
                const st = await box('.inbox-folder-toolbar .list-bar-menu .gl-state-menu > button');
                check(`${label}: the state selector (in the View panel since task #22678) sits inside the gutter too`, inside(st), JSON.stringify(st));
                await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').click(); true`); await settle(250);
            }
            { // task #22851 (Codex Designer MUST on review #22847): at 390 the Goals count is the header's capsule beside the title, as Activity and Saved (task #22711, the shared pill), not a line under the toolbar; 1280 keeps its line
                const sum = await ev(`(() => { const s = document.querySelector('#group-table-view .gl-summary'); return { line: !!s && s.getClientRects().length > 0, text: s ? s.textContent.replace(/\\s+/g, ' ').trim() : '', pill: [...document.querySelectorAll('.phone-count-pill')].some(p => p.getClientRects().length) }; })()`);
                if (mobile) {
                    await waitFor(`/^3 goals$/.test(document.querySelector('#top-phone-bar .phone-count-pill')?.textContent.trim() || '')`, `${label}: the header's count pill says 3 goals`, 8000).catch(() => {});
                    let err = ''; try { await assertCountPill(ev, `${label} Goals`, /^3 goals$/); } catch (e) { err = e.message; }
                    check(`${label}: the count is the header's capsule beside "Goals" ("3 goals", the shared pill of task #22711)`, !err, err);
                    check(`${label}: no count line under the toolbar (the header says it)`, !sum.line, JSON.stringify(sum));
                } else check(`${label}: 1280 is unchanged: the line under the toolbar says "3 goals · 2 active · 1 in the backlog" and there is no header pill`, sum.line && sum.text === '3 goals · 2 active · 1 in the backlog' && !sum.pill, JSON.stringify(sum));
            }
            await pick('all'); // the rest of this suite includes open and finished goals
            await waitFor(`document.querySelectorAll('.goal-decision-title').length === 5`, 'all five goals including the finished one', 10000); await settle(300);
            { // #22056: one expand-all / collapse-all icon beside New goal, named for what it does next; no robot on this toolbar
                const fold = () => ev(`(() => { const b = document.querySelector('.inbox-folder-toolbar .goals-fold-all'), r = b && b.getBoundingClientRect(), tg = [...document.querySelectorAll('.goal-decision-toggle')].map(t => t.getAttribute('aria-expanded')); return { label: b && b.getAttribute('aria-label'), icon: b && b.querySelector('.material-icons').textContent, title: b && b.title, w: r && Math.round(r.width), h: r && Math.round(r.height), tg, robot: !!document.querySelector('.inbox-folder-toolbar .agent-copy'), beforeNew: !!(b && b.nextElementSibling && !!b.parentElement.querySelector('.goals-new')) }; })()`);
                const press = async () => { await ev(`document.querySelector('.inbox-folder-toolbar .goals-fold-all').click(); true`); await settle(250); };
                let f = await fold();
                check(`${label}: some goals are open, so the icon says Expand all goals (unfold_more); no robot (mock v4, task #22678; was: the robot is present)`, f.label === 'Expand all goals' && f.icon === 'unfold_more' && f.title === f.label && f.tg.includes('true') && f.tg.includes('false') && !f.robot, JSON.stringify(f));
                check(`${label}: the icon sits right before New goal`, f.beforeNew, JSON.stringify(f));
                if (mobile) check(`${label}: a 44 px target`, f.w >= 44 && f.h >= 44, `${f.w}x${f.h}`);
                await press(); f = await fold();
                check(`${label}: pressed, every goal is open and the icon says Collapse all goals (unfold_less)`, f.tg.length === 5 && f.tg.every(x => x === 'true') && f.label === 'Collapse all goals' && f.icon === 'unfold_less', JSON.stringify(f));
                await press(); f = await fold();
                check(`${label}: pressed again, every goal is folded and the icon says Expand all goals`, f.tg.every(x => x === 'false') && f.label === 'Expand all goals' && f.icon === 'unfold_more', JSON.stringify(f));
            }

            const g = await geometry();
            check(`${label}: the Goals page has a search box named "Search goals" and the Filters icon in the same row, to its right`, g && g.qName === 'Search goals' && (mobile ? g.searchW === 0 : g.sameRow && g.right) && /Filters/.test(g.toggleName), JSON.stringify(g));
            if (mobile) check(`${label}: the pills are not in the row (one select in the Filters sheet since #8700), the page's box is not drawn (the top pill is the search, #13591), nothing is wider than the screen`, g && !g.select && !g.pills && g.searchW === 0 && g.over <= 0, JSON.stringify(g));
            else check(`${label}: the state pills are in the row (All, Active, Blocked, Backlog, Done, Dropped) with their counts`, g && !g.pills && (await ev(`[...document.querySelectorAll('.gl-state-menu [role=menuitemcheckbox]')].map(b => b.textContent.trim()).join('|')`)) === 'All 5|Active 2|Blocked 1|Backlog 1|Done 1|Dropped 0');

            await pick('blocked'); await settle(300);
            check(`${label}: the Blocked pill shows only the blocked goal`, JSON.stringify(await titles()) === JSON.stringify(['Cut the cold start']), JSON.stringify(await titles()));
            await pick('all'); await settle(300);

            await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').click(); true`); await settle(200);
            const labels = await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .list-bar-field-label')].filter(e => e.getClientRects().length).map(e => e.textContent.trim()).join('|')`);
            check(`${label}: the Filters panel has Team, Driver, Updated since and Sort`, /Team/.test(labels) && /Driver/.test(labels) && /Updated since/.test(labels) && /Sort/.test(labels), labels);
            check(`${label}: no label of the Filters panel wraps (each sits above its box)`, await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .list-bar-menu .list-bar-field-label')].filter(e => e.getClientRects().length).every(e => e.getBoundingClientRect().height < 22 && e.getBoundingClientRect().width >= 110)`));
            await setField('inbox-goals-team', 'team-b'); await settle(400);
            const chipText = () => ev(`[...document.querySelectorAll('.inbox-folder-toolbar .list-bar-chip-text')].map(e => e.textContent).join('|')`);
            check(`${label}: a Team filter shows only that team's goals, as a chip "Team: team-b"`, JSON.stringify(await titles()) === JSON.stringify(['Close the old board', 'Plan the migration', 'Write the guide']) && (await chipText()) === 'Team: team-b', JSON.stringify([await titles(), await chipText()]));
            check(`${label}: the icon says one filter is on`, /1 on/.test(await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').getAttribute('aria-label')`)));
            await setField('inbox-goals-driver', 'Orchestrator'); await settle(400);
            check(`${label}: Team and Driver together narrow further`, JSON.stringify(await titles()) === JSON.stringify(['Close the old board', 'Plan the migration']), JSON.stringify(await titles()));
            check(`${label}: the filters are kept in the browser for the folder`, /team-b/.test(await ev(`localStorage.getItem('coral-inbox-goals-filters') || ''`)));
            check(`${label}: the folder list (the sidebar) is as it was`, (await folders()) === before, before + ' vs ' + (await folders()));

            await ev(`document.querySelector('.inbox-folder-toolbar input[type=search]').focus(); true`);
            await ev(`(() => { const q = document.querySelector('.inbox-folder-toolbar input[type=search]'); q.value = 'migration'; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`[...document.querySelectorAll('.goal-decision-title')].filter(b => b.getClientRects().length).length === 1`, 'the search narrows', 6000);
            check(`${label}: the search narrows inside the filters`, JSON.stringify(await titles()) === JSON.stringify(['Plan the migration']), JSON.stringify(await titles()));
            await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .list-bar-chip-all')].forEach(b => b.click()); true`); await settle(500);
            check(`${label}: Clear all gives every goal back`, (await titles()).length === 5, JSON.stringify(await titles()));
            await pick('done'); await settle(600);
            check(`${label}: the Done pill reads the finished goals and lists them (#14601)`, JSON.stringify(await titles()) === JSON.stringify(['Close the old board']), JSON.stringify(await titles()));
            await pick('all'); await settle(600);

            // #14663 (QA Reviewer 2): a page opened with Done SAVED as the filter reads the finished goals first; the other pills' counts must still come from the open goals (one open read first, then Done's own)
            await pick('done'); await settle(600);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady('startup', 'liveList', 'settings'); await ev(POPULATED_CHAT_COUNTS);
            await ev(`(() => { const R = window.fetch; window.fetch = (u, o) => /\\/api\\/goals(\\?|$)/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({ goals: ${JSON.stringify(GOALS)}.filter(g => { const states = new URL(String(u), location.href).searchParams.get('state'); return states ? states.split(',').includes(g.state) : !['done','dropped'].includes(g.state); }) }), { status: 200, headers: { 'Content-Type': 'application/json' } })) : R(u, o); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('.view-list-item').length > 3 || !!document.querySelector('.view-list select')`, 'the folders again', 10000);
            if (mobile) await ev(`(() => { const s = document.querySelector('.view-list select'); if (s) { s.value = 'goals'; s.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
            else await ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`);
            await waitFor(`/Close the old board/.test(document.body.innerText)`, `${label}: the saved Done pill lists the finished goal`, 10000); await settle(600);
            const saved = await ev(`[...document.querySelectorAll('.gl-state-menu [role=menuitemcheckbox]')].map(b=>b.textContent.trim()).join('|')`);
            check(`${label}: after a reload with Done saved, the other pills still count every goal (#14663)`, /All 5/.test(saved) && /Active 2/.test(saved) && /Blocked 1/.test(saved) && /Backlog 1/.test(saved) && /Done 1/.test(saved), saved);
            await pick('all'); await settle(600);
        }
    } finally { await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} Inbox Goals toolbar checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
