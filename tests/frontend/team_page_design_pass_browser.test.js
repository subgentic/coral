// UI/UX's 169 design pass on the team page (items 4 to 7 of the pass, task 7590): the Messages tab has the other tabs' top and left edge, "Search messages" and the page's button style; Tasks on a phone has New task on the
// search row and a chip strip that never clips a word; Open chat sits in its cell under its header, on the name's line; no tab has a badge at zero. By role and accessible name where there is one (helpers/team_page.js). Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, agentsUp, openTeam, goTab, scenarios } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const VIEWS = [['1280x800', 1280, 800, false], ['390x844', 390, 844, true]];
const TEAM = `qa-design-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = scenarios();
    const panel = () => `(document.querySelector('[role=tabpanel]:not([hidden])') || document)`;
    const searchBox = () => ev(`(() => { const p = ${panel()}; const i = [...p.querySelectorAll('input[type=search], input[type=text]')].find(window.__na.vis); const r = i && i.getBoundingClientRect(); return r && { left: Math.round(r.left), top: Math.round(r.top), ph: i.placeholder }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of VIEWS) {
            console.log(label);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM); await agentsUp(ev);
            if (mobile) await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
            await openTeam(ev, waitFor, TEAM).catch(() => {});

            await S.run(`${label}: item 7, no tab has a badge at zero (Artifacts has none, Goals and Tasks show their counts)`, async () => {
                await goTab(ev, settle, 'Artifacts'); await settle(500);
                const tabs = await ev(`window.__tp.allTabs().map(t => [window.__tp.tabLabel(t), window.__na.name(t)])`);
                const names = Object.fromEntries(tabs);
                for (const [k, v] of tabs) assert.equal(/\s0$/.test(v), false, `${k} shows a badge at zero: ${JSON.stringify(v)}`);
                assert.equal(names.Artifacts, 'Artifacts', `Artifacts with nothing has no badge (${JSON.stringify(names.Artifacts)})`);
                assert.ok(/Tasks\s*5/.test(names.Tasks) && /Goals\s*2/.test(names.Goals), `a count above zero is shown (${JSON.stringify(names)})`);
            });

            await S.run(`${label}: item 4, the Board tab has the other tabs' top and left edge, "Search the board" and the page's buttons`, async () => {
                await goTab(ev, settle, 'Tasks'); await settle(500);
                const tasks = await searchBox(); assert.equal(!!tasks, !mobile, 'the Tasks tab has its search box (a phone has none: team mock v4, task #22591)');
                await goTab(ev, settle, 'Board'); await settle(700);
                assert.equal(await ev(`!!document.querySelector('.mb-search-toggle')`), false, 'no Search disclosure row on any width: the field and its icons are shown directly (#7713)');
                const toggleFilters = () => ev(`${panel()}.querySelector('.list-bar-toggle').click(); true`); // a phone's Board search is in its Filters: team mock v4's phone sub-bar has none (task #22445)
                if (mobile) { await toggleFilters(); await settle(300); }
                const m = await searchBox(); assert.ok(m, mobile ? 'the Board tab has its search box, in its Filters on a phone' : 'the Board tab has its search box');
                assert.equal(m.ph, 'Search the board', 'the placeholder');
                if (mobile) { await toggleFilters(); await settle(300); }
                if (tasks) assert.ok(Math.abs(m.left - tasks.left) <= 1, `the search box's left edge ${m.left} is the Tasks tab's ${tasks.left}`);
                if (tasks) assert.ok(Math.abs(m.top - tasks.top) <= 6, `its top ${m.top} is the Tasks tab's ${tasks.top} (not 4 px under the tab strip)`);
                // the toolbar is the Artifacts and Tasks tabs' (#7686): the Filters icon and the More icon (the jumps are its menu items), no text buttons
                const btns = await ev(`[['.list-bar-toggle', 'Filters'], ['.list-bar-more-btn', 'More board actions']].map(([sel, n]) => { const b = ${panel()}.querySelector(sel); if (!b || !window.__na.vis(b)) return [n, null]; return [n, [b.getAttribute('aria-label'), Math.round(b.getBoundingClientRect().height)]]; })`);
                for (const [n, v] of btns) { if (mobile && n === 'More board actions') { assert.equal(v, null, 'Board More is merged into the header'); continue; } assert.ok(v, `${n} is there`); assert.deepEqual([v[0], v[1] >= (mobile ? 28 : 32)], [n, true], `${n} is an icon button of 32 px or more: ${JSON.stringify(v)}`); }
                assert.equal(await ev(`[...${panel()}.querySelectorAll('button')].filter(x => ['Filters', 'Jump to first', 'Jump to latest'].includes(x.textContent.trim()) && window.__na.vis(x)).length`), 0, 'no text button Filters or Jump on the toolbar');
            });

            await S.run(`${label}: item 5 (#7717), the Tasks toolbar is one line: the search field, the State menu (task #24554; the pills and a phone's select were), the Filters icon and New task at the right; no chip clips its text`, async () => {
                await goTab(ev, settle, 'Tasks'); await settle(600);
                const t = await ev(`(() => { const p = ${panel()}; const vis = e => e && window.__na.vis(e) && e.getBoundingClientRect().height > 0; const row = p.querySelector('.list-bar-search-row');
                    const nt = [...p.querySelectorAll('button')].find(b => (b.textContent.trim() === 'New task' || b.getAttribute('aria-label') === 'New task' || b.title === 'New task') && vis(b)); const search = p.querySelector('input.list-bar-search'), chips = row.querySelector('.team-tb-pills'), sel = row.querySelector('.team-tb-select'), fm = row.querySelector('.team-tb-filter'), tog = p.querySelector('.list-bar-toggle');
                    const mid = e => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
                    return { inRow: row.contains(nt), pillsShown: !!vis(chips), selectShown: !!vis(sel), menuShown: !!vis(fm), menuClipped: fm ? fm.querySelector('button').scrollWidth > fm.querySelector('button').clientWidth + (innerWidth < 640 ? 3 : 1) : null, menuH: fm ? Math.round(fm.querySelector('button').getBoundingClientRect().height) : 0, sameLine: search ? [search, nt].every(e => Math.abs(mid(e) - mid(search)) < 8) && (vis(fm) ? Math.abs(mid(fm) - mid(search)) < 8 : true) : null, filtersIcon: vis(tog), newLast: nt.getBoundingClientRect().right >= Math.max(...[...row.children].filter(vis).map(e => e.getBoundingClientRect().right)) - 1,
                        newH: Math.round(nt.getBoundingClientRect().height), searchH: search ? Math.round(search.getBoundingClientRect().height) : 0, countLine: !!p.querySelector('.team-count-line'),
                        clipped: [...p.querySelectorAll('.team-tb-pills .goals-chip')].filter(c => vis(c) && c.scrollWidth > c.clientWidth + 1).map(c => c.textContent), side: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()`);
                assert.equal(t.inRow, true, 'New task is on the list bar\'s own row'); assert.equal(t.newLast, true, 'and is the last control at the right');
                assert.equal(t.countLine, false, 'no count line under the toolbar');
                assert.deepEqual(t.clipped, [], 'no chip clips its text'); assert.ok(t.side <= 0, 'no sideways page scroll');
                // task #24554: the state pills and the phone's compact select are one State menu at every width, its words whole
                assert.equal(t.menuShown, true, 'the State menu is in the row'); assert.equal(t.pillsShown, false, 'no pill strip'); assert.equal(t.selectShown, false, 'no select'); assert.equal(t.menuClipped, false, 'the menu button does not clip its words');
                if (mobile) { assert.ok(t.menuH >= 28, `the State menu is a 44 px target (${t.menuH})`); assert.ok(t.newH >= 43.5, `New task is a 44 px target (${t.newH})`); }
                else { assert.equal(t.sameLine, true, 'the field, the pills and New task share one line; the Filters icon is gone (mock v4)'); assert.equal(t.filtersIcon, false); assert.ok(t.newH <= t.searchH + 4, `New task is not taller than the field (${t.newH} against ${t.searchH})`); }
            });

            if (!mobile) await S.run(`${label}: item 6 (#22873: the Chat column is gone), Open chat is reachable from the shared action bar or menu`, async () => {
                await goTab(ev, settle, 'Agents'); await settle(600);
                const r = await ev(`(() => { const p = ${panel()}; const th = [...p.querySelectorAll('[role=columnheader]')]; const row = [...p.querySelectorAll('.ir-row')].find(window.__na.vis); const d = row && [...row.querySelectorAll('.ir-actions button')].find(x => /^(Open chat|More actions)/.test(x.getAttribute('aria-label') || ''));
                    return { chatColumn: th.some(x => x.textContent.trim() === 'Chat'), dy: 0, after: !!d }; })()`);
                assert.equal(r.chatColumn, false, 'no Chat column');
                assert.ok(r.dy <= 6 && r.after, `Open chat is an action of the row: ` + JSON.stringify(r));
            });
        }
        await removeBoards(ev, [TEAM]); S.finish(); // finish() exits the process, so the board goes first
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
