// The team page's shell (#7453, stage 1; UI/UX's team page doc 7aa984fe and mock 896e13f3): a team's row opens the page on Goals; the header holds the team's name and ONE status and the buttons Add agent and Actions;
// a tablist named Team has Goals, Messages, Tasks, Agents, Artifacts, Knowledge (Settings is a popout button, #8853) (counts in the names); Left/Right/Home/End move between the tabs; and the header and the tab strip are at the same pixels
// on every tab and on a goal's page and a task's page, at 1280, 1024 and 390 px. Written failing-first by QA (#7466): controls by role and accessible name (helpers/team_page.js), never an id or a class.
// Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, TABS, seed, openTeam, goTab, panelDrawn, closeSettings, rect, scenarios } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const VIEWS = [['1280x800', 1280, 800, false], ['1024x768', 1024, 768, false], ['390x844', 390, 844, true]];
const TEAM = `qa-team-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = scenarios();
    let phone = false; // a phone's More button names the open tab behind it (Board, Knowledge: #10759), so the strip beside it is as wide as the button leaves it: its width is the one thing that moves there (#10903)
    const same = (a, b, what) => { assert.ok(a && b, `${what}: the header and the tab strip are there`); for (const part of ['h1', 'tabs']) { assert.ok(a[part] && b[part], `${what}: the ${part} is there`); for (const k of (phone && part === 'tabs' ? ['x', 'y', 'h'] : ['x', 'y', 'w', 'h'])) assert.ok(Math.abs(a[part][k] - b[part][k]) <= 0.5, `${what}: the ${part} ${k} moved from ${a[part][k]} to ${b[part][k]}`); } };
    const key = async k => { await ev(`(() => { const e = document.activeElement; e.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); return true; })()`); await settle(100); await panelDrawn(ev); await settle(200); }; /* (the key selects the tab, whose page is a lazy module: its focus is taken once the page is drawn, #19776) */
    const activeTab = () => ev(`(() => { const t = window.__tp.allTabs().find(x => x.getAttribute('aria-selected') === 'true'); return t ? window.__tp.tabLabel(t) : ''; })()`);
    const focusedTab = () => ev(`(() => { const e = document.activeElement; return e && e.getAttribute('role') === 'tab' ? window.__tp.tabLabel(e) : ''; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of VIEWS) {
            phone = mobile;
            console.log(label);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM);
            if (mobile) await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
            await S.run(`${label}: the team's row opens the team page on Goals, with the team's name in an h1 and no tab but Goals selected`, async () => {
                await openTeam(ev, waitFor, TEAM); await settle(400);
                assert.equal(await activeTab(), 'Goals', 'the page opens on Goals');
                assert.ok(await ev(`window.__tp.tablist() !== null`), 'a tablist named Team');
            });
            await S.run(`${label}: the header has ONE status (a button or text) and the buttons Add agent and More, and the h1 starts with the team's name`, async () => {
                if (mobile) { await ev(`document.getElementById('team-page-more').click(); true`); await settle(250); } // a phone's header has ONE button, More, with Add agent as its first item (UI/UX, #7453 round 1)
                const r = await ev(`(() => { const t = window.__tp; const h = t.h1(); const status = h ? [...h.querySelectorAll('*')].map(e => window.__na.text(e)).filter(x => /need attention|all well|running|working|idle/i.test(x)) : []; return { h1: h ? window.__na.text(h) : '', add: !!t.find('button', /^Add agent$/i), more: !!t.find('button', /^More team actions$/i), statuses: [...new Set(status)] }; })()`);
                if (mobile) { await ev(`document.getElementById('team-page-more').click(); true`); await settle(150); } // close it again
                assert.ok(r.h1.startsWith(TEAM), `the h1 starts with the team name (got ${JSON.stringify(r.h1)})`);
                assert.ok(r.add, 'a button named Add agent'); assert.ok(r.more, 'a button named More team actions (it says More; the name tells it from the tab strip\'s, #10942, #15856)');
                assert.ok(r.statuses.length <= 1, `one status in the header, not ${r.statuses.length}: ${JSON.stringify(r.statuses)}`);
            });
            await S.run(`${label}: the tablist named Team has the nine tabs in order (Needs you second, Board seventh, Linked teams last), each name carrying its count where it has one`, async () => {
                const names = await ev(`window.__tp.allTabs().map(t => window.__tp.tabLabel(t))`); // a phone has Knowledge and Board behind its More menu (team_tabs_more_browser): they are still the tablist's tabs
                assert.deepEqual(names, TABS, 'the tabs, in order');
                const full = await ev(`window.__tp.allTabs().map(t => window.__na.name(t))`);
                assert.ok(/Goals\s*2/.test(full[0]), `Goals carries its count 2 (got ${JSON.stringify(full[0])})`);
                assert.ok(/Tasks\s*5/.test(full[3]), `Tasks carries its count 5 (got ${JSON.stringify(full[3])})`);
                assert.ok(/Agents\s*2/.test(full[2]), `Agents carries its count 2 (got ${JSON.stringify(full[2])})`);
                const shown = await ev(`({ row: window.__tp.allTabs().filter(t => t.getClientRects().length).map(t => window.__tp.tabLabel(t)), more: !!document.getElementById('team-tab-more')?.getClientRects().length, menu: [...document.querySelectorAll('#team-tabs-more-menu [role=menuitem]')].map(i => i.querySelector('.team-more-label').textContent.trim()) })`);
                if (mobile) { // #22482: a phone shows five tabs and More, and More holds the other four, in the strip's order
                    assert.deepEqual(shown.row, TABS.slice(0, 5), 'a phone\'s row is Goals, Needs you, Agents, Tasks and Artifacts');
                    assert.ok(shown.more, 'a phone has the More tabs button');
                    assert.deepEqual(shown.menu, TABS.slice(5), 'More holds Knowledge, Board, Branches and Linked teams');
                } else { assert.deepEqual(shown.row, TABS, 'a desktop shows all nine tabs'); assert.ok(!shown.more, 'a desktop has no More tabs button'); }
            });
            await S.run(`${label}: the tablist is one tab stop with Left, Right, Home and End moving between the tabs (roving tabindex, selection follows focus)`, async () => {
                await ev(`(() => { const t = window.__tp.tabs().find(x => x.getAttribute('aria-selected') === 'true'); t.focus(); return true; })()`);
                const tabindexes = await ev(`window.__tp.tabs().map(t => t.tabIndex)`);
                assert.deepEqual(tabindexes.filter(i => i === 0).length, 1, `exactly one tab is a tab stop (got ${JSON.stringify(tabindexes)})`);
                await key('ArrowRight'); assert.equal(await focusedTab(), 'Needs you', 'Right moves to Needs you');
                // A phone's row is five tabs and More (#22482, mock v4): the keys move between the tabs in the row (team_page.js skips the ones behind More), so End is Artifacts there; a desktop's row is all nine
                const last = mobile ? 'Artifacts' : 'Linked teams';
                await key('End'); assert.equal(await focusedTab(), last, `End moves to ${last}`);
                await key('ArrowRight'); assert.equal(await focusedTab(), 'Goals', 'Right wraps to Goals');
                await key('ArrowLeft'); assert.equal(await focusedTab(), last, `Left wraps to ${last}`);
                await key('Home'); assert.equal(await focusedTab(), 'Goals', 'Home moves to Goals');
            });
            await S.run(`${label}: the header and the tab strip are at the same pixels on every tab`, async () => {
                await goTab(ev, settle, 'Goals'); const base = await rect(ev);
                for (const t of TABS) { await goTab(ev, settle, t); assert.equal(await activeTab(), t, `${t} is selected after clicking it`); same(base, await rect(ev), `on ${t}`); }
                await goTab(ev, settle, 'Goals');
            });
            await S.run(`${label}: the header and the tab strip stay at the same pixels on a goal's page and on a task's page`, async () => {
                const base = await rect(ev);
                const open = async (rx, sel) => { assert.ok(await ev(`(() => { const e = window.__tp.find(${JSON.stringify(sel)}, ${rx}); if (!e) return false; e.click(); return true; })()`), `no ${sel} named ${rx}`); await settle(400); };
                const hidden = () => ev(`['team-page-head', 'team-tabs-row'].every(id => getComputedStyle(document.getElementById(id)).display === 'none')`);
                const back = sel => ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.getClientRects().length); if (!b) return false; b.click(); return true; })()`);
                await open('/Explore goals with two teams/', 'button, a, [role=row], tr');
                if (phone) { await waitFor(`['team-page-head', 'team-tabs-row'].every(id => getComputedStyle(document.getElementById(id)).display === 'none')`, 'on the goal page the phone has its own bar: the team header and strip are not drawn over it (#11314)', 20000); assert.ok(await back('#team-panel-goals .goal-main .goals-back'), 'the goal page has its way back'); await waitFor(`['team-page-head', 'team-tabs-row'].every(id => getComputedStyle(document.getElementById(id)).display !== 'none')`, 'the header and strip are back', 20000); await settle(400); } /* a goal's page on a phone is a drill-down: the header and strip come back, at the same pixels, with the list */
                same(base, await rect(ev), 'on the goal page');
                await goTab(ev, settle, 'Tasks'); await open('/Add the goal filter/', 'button, a, [role=row], tr');
                if (phone) { await waitFor(`['team-page-head', 'team-tabs-row'].every(id => getComputedStyle(document.getElementById(id)).display === 'none')`, 'on the task page the phone has its own bar', 20000); assert.ok(await back('#team-panel-item .goals-back'), 'the task page has its way back'); await waitFor(`['team-page-head', 'team-tabs-row'].every(id => getComputedStyle(document.getElementById(id)).display !== 'none')`, 'the header and strip are back', 20000); await settle(400); }
                same(base, await rect(ev), 'on the task page');
            });
            await S.run(`${label}: The tabs have their own address (/team/<name>/<tab>); Settings, a popout, has none and leaves the address as it was`, async () => {
                await goTab(ev, settle, 'Board'); await settle(300);
                const path = await ev(`location.pathname`);
                assert.ok(new RegExp('/team/' + TEAM + '/board$').test(path), `the address is /team/${TEAM}/board (got ${path})`);
                await goTab(ev, settle, 'Settings'); await settle(300);
                assert.equal(await ev(`location.pathname`), path, 'the Settings dialog does not change the address');
                await closeSettings(ev, settle);
            });
        }
        await removeBoards(ev, [TEAM]); S.finish(); // finish() exits the process, so the board goes first
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
