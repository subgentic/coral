// Task #24446 (the Operator: "backlog shouldn't show up when active filter is set"): with the Active state picked, a goal list shows no Backlog section and no backlog goal; the state counts stay as
// they were (Backlog 1 is still counted under its own choice). All and Backlog show the backlog as before (the Backlog section under the active goals with All; the backlog goal alone with Backlog).
// Every place a goal list is drawn: the Inbox Goals folder at 1280 in Compact and in Normal and on a 390 phone, and the team page's Goals tab at 1280 and 390. The Inbox goals are stood in at GET /api/goals,
// the team page's through helpers/goals_stub.js. Drives Chrome over CDP against the isolated dev server; CORAL_SCREENSHOT_DIR keeps a shot of each Active list.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab } = require('./helpers/team_page');
const { GOALS_STUB, SHOW_ALL_GOALS } = require('./helpers/goals_stub');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const TEAM = `qa-active-backlog-${Date.now() % 100000}`;
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;

const g = (id, title, state, at) => ({ id, board_id: 'team-a', title, outcome: 'x', state, driver: 'Orchestrator', updated_at: `2026-11-${at}T10:00:00Z`, rollup: { done: 0, active: state === 'active' ? 1 : 0, blocked: 0, queued: 1 } });
const INBOX_GOALS = [g(1, 'Ship the installer', 'active', 20), g(2, 'Fix the flaky suites', 'active', 19), g(3, 'Wait on the vendor', 'blocked', 18), g(4, 'Idea for later', 'proposed', 21), g(5, 'Old cleanup', 'done', 10)];
const TOTALS = { proposed: 1, active: 2, blocked: 1, done: 1, dropped: 0 };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const found = [];
    let checks = 0;
    const check = (label, ok, detail) => { checks++; if (!ok) found.push(`${label}${detail === undefined ? '' : ' - ' + detail}`); };
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // What a list shows: its section heads (Active, Backlog) and the goal titles on screen.
    const seen = scope => ev(`(() => { const p = document.querySelector('${scope}') || document; const vis = e => !!e.getClientRects().length && !e.closest('[hidden]');
        return { sections: [...p.querySelectorAll('.goal-section')].filter(vis).map(s => s.querySelector('b')?.textContent || ''), titles: [...p.querySelectorAll('.goal-decision-head')].filter(vis).map(h => (h.querySelector('.goal-decision-title, .ir-name')?.textContent || '').replace(/^#\\d+\\s+/, '').replace(/goal #\\d+.*$/, '').trim()) }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // ── the Inbox Goals folder ──
        for (const [label, w, h, mobile, mode] of [['Inbox 1280 Compact', 1280, 800, false, 'compact'], ['Inbox 1280 Normal', 1280, 800, false, 'normal'], ['Inbox 390', 390, 844, true, 'normal']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await ev(`try { localStorage.removeItem('coral-inbox-goals-filters'); localStorage.setItem('coral-row-size', '${mode}'); } catch {} true`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await ev(`(() => { const R = window.fetch, G = ${JSON.stringify(INBOX_GOALS)}, T = ${JSON.stringify(TOTALS)};
                window.fetch = (u, o) => { if (!/\\/api\\/goals(\\?|$)/.test(String(u))) return R(u, o); const state = new URL(String(u), location.href).searchParams.get('state');
                    const rows = state ? G.filter(x => state.split(',').includes(x.state)) : G.filter(x => !['done', 'dropped'].includes(x.state));
                    return Promise.resolve(new Response(JSON.stringify({ goals: rows, next_cursor: '', state_counts: T }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; return true; })()`);
            await ev(`(() => { const d = document.documentElement; if ('${mode}' === 'compact') d.dataset.rowSize = 'compact'; else delete d.dataset.rowSize; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            if (mobile) { await waitFor(`!!document.querySelector('.view-list select')`, `${label}: the folder picker`, 10000); await ev(`(() => { const s = document.querySelector('.view-list select'); s.value = 'goals'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); }
            else { await waitFor(`!!document.querySelector('.view-list-item[data-key="goals"]')`, `${label}: the folders`, 10000); await ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`); }
            await waitFor(`document.querySelectorAll('.goal-decision-head').length >= 1 && !!document.querySelector('.inbox-folder-toolbar .gc-states.filter-menu')`, `${label}: the goals`, 10000); await settle(400);
            const size = await ev(`document.documentElement.dataset.rowSize || ''`);
            if (!mobile) check(`${label}: the page is in ${mode} rows`, (size || 'normal') === mode, size);
            check(`${label}: the folder opens on Active`, await ev(`/Active/.test(document.querySelector('.inbox-folder-toolbar .gc-states.filter-menu>button')?.textContent || '')`));
            const active = await seen('#group-table-view');
            check(`${label}: Active shows no Backlog section`, !active.sections.includes('Backlog'), JSON.stringify(active));
            check(`${label}: Active shows no backlog goal`, !active.titles.includes('Idea for later') && active.titles.includes('Ship the installer') && active.titles.includes('Fix the flaky suites'), JSON.stringify(active));
            check(`${label}: the summary counts no backlog under Active`, !/in the backlog/.test(await ev(`document.querySelector('.gl-summary')?.textContent || ''`)), await ev(`document.querySelector('.gl-summary')?.textContent || ''`));
            await shot(`active-hides-backlog-${label.replace(/\s+/g, '-').toLowerCase()}`);
            await ev(`document.querySelector('.inbox-folder-toolbar .gc-states.filter-menu>button').click(); true`);
            await waitFor(`[...document.querySelectorAll('.inbox-folder-toolbar .gc-states.filter-menu .menu-item-count')].length >= 6 && [...document.querySelectorAll('.inbox-folder-toolbar .gc-states.filter-menu .menu-item-count')].every(n => /^\\d+$/.test(n.textContent))`, `${label}: the counts`, 10000);
            const counts = await ev(`[...document.querySelectorAll('.inbox-folder-toolbar .gc-states.filter-menu [role=menuitemcheckbox]')].map(b => (b.getAttribute('aria-label') || b.textContent).replace(/\\s+/g, ' ').trim()).join('|')`);
            check(`${label}: the state counts stay`, counts === 'All 5|Active 2|Blocked 1|Backlog 1|Done 1|Dropped 0', counts);
            for (const [pick, want] of [['All', { section: true, goal: true }], ['Backlog', { section: false, goal: true }]]) {
                await ev(`(() => { if (!document.querySelector('.inbox-folder-toolbar .gc-states.filter-menu [role=menu]:not([hidden])')) document.querySelector('.inbox-folder-toolbar .gc-states.filter-menu>button').click(); [...document.querySelectorAll('.inbox-folder-toolbar .gc-states.filter-menu [role=menuitemcheckbox]')].find(b => (b.querySelector('.more-item-label')?.textContent ?? b.textContent).trim().startsWith('${pick}')).click(); return true; })()`);
                await waitFor(`/${pick}/.test(document.querySelector('.inbox-folder-toolbar .gc-states.filter-menu>button')?.textContent || '')`, `${label}: ${pick} is picked`, 8000); await settle(400);
                const s = await seen('#group-table-view');
                check(`${label}: ${pick} shows the backlog goal`, s.titles.includes('Idea for later') === want.goal, JSON.stringify(s));
                if (want.section) check(`${label}: ${pick} shows the Backlog section under the active goals`, s.sections.includes('Backlog'), JSON.stringify(s));
                if (pick === 'Backlog') check(`${label}: Backlog shows the backlog goal alone`, s.titles.length === 1, JSON.stringify(s));
            }
            await ev(`try { localStorage.removeItem('coral-inbox-goals-filters'); localStorage.removeItem('coral-row-size'); } catch {} true`);
        }
        // ── the team page's Goals tab ──
        for (const [label, w, h, mobile] of [['team page 1280', 1280, 800, false], ['team page 390', 390, 844, true]]) {
            const panel = '#team-panel-goals';
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM); if (mobile) await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
            await ev(GOALS_STUB); await openTeam(ev, waitFor, TEAM).catch(() => {});
            await goTab(ev, settle, 'Goals'); await waitFor(`document.querySelectorAll('${panel} .goal-decision-head').length >= 1`, `${label}: the goals`, 10000); await settle(400);
            const active = await seen(panel);
            check(`${label}: the tab opens on Active, which shows no Backlog section`, !active.sections.includes('Backlog'), JSON.stringify(active));
            check(`${label}: Active shows the active goal and no backlog goal`, active.titles.length === 1 && /Ship the new installer/.test(active.titles[0]), JSON.stringify(active));
            const pills = await ev(`(() => { const p = document.querySelector('${panel}'); const sel = [...p.querySelectorAll('select')].find(s => /Show goals that are/i.test(s.getAttribute('aria-label') || '')); const menu = [...p.querySelectorAll('.filter-menu [role=menuitemcheckbox]')].map(i => ((i.querySelector('.more-item-label')?.textContent ?? '') + ' ' + (i.querySelector('.menu-item-count')?.textContent ?? '')).trim()); if (menu.length) return menu; /* the State menu (task #24554) */ return sel ? [...sel.options].map(o => o.textContent.replace(/[^A-Za-z0-9]+/g, ' ').trim()) : [...p.querySelectorAll('[role=group] button')].map(b => b.textContent.replace(/[^A-Za-z0-9]+/g, ' ').trim()); })()`);
            check(`${label}: the state counts stay`, ['All 5', 'Active 1', 'Blocked 1', 'Backlog 1', 'Done 1', 'Dropped 1'].every(x => pills.includes(x)), JSON.stringify(pills));
            await shot(`active-hides-backlog-${label.replace(/\s+/g, '-')}`);
            await ev(SHOW_ALL_GOALS);
            await waitFor(`document.querySelectorAll('${panel} .goal-decision-head').length >= 5`, `${label}: All`, 8000); await settle(300);
            const all = await seen(panel);
            check(`${label}: All shows the Backlog section with the backlog goal`, all.sections.includes('Backlog') && all.titles.some(t => /Docs pass/.test(t)), JSON.stringify(all));
        }
        if (found.length) { console.log(found.map(f => 'FAIL ' + f).join('\n')); throw new Error(`${found.length} of ${checks} checks failed`); }
        console.log(`PASS ${checks} checks: with Active picked no list shows the Backlog section or a backlog goal, the counts stay, and All and Backlog show the backlog (Inbox 1280 Compact and Normal, Inbox 390, team page 1280 and 390)`);
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
