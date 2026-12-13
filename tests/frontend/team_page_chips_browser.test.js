const { TOUCH_AREA } = require('./helpers/touch_area');
// The state filter of the Goals and Tasks tabs at 390 px and at 200% text (#7717, which replaced the strip that scrolled sideways, UI/UX #7453 round 1; since task #24554 the one State menu, not a compact select):
// ONE button on the toolbar line, 44 px high, naming the choice; choosing another in its menu checks that choice and the button names it; the two tabs' buttons are the same height and nothing scrolls sideways. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab, scenarios } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const TEAM = `qa-chips-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = scenarios();
    // Task #24554: the pills and the compact select are one State menu (filter_menu.js) at every width: its button names the choice, its menu holds every state.
    const sel = () => ev(`(() => { const w = [...document.querySelectorAll('#team-page-view [role=tabpanel]:not([hidden]) .team-tb-filter')].find(e => e.getClientRects().length); if (!w) return null; const b = w.querySelector('.filter-menu-btn'), r = b.getBoundingClientRect(), pills = document.querySelector('#team-page-view .team-tb-pills, #team-page-view .team-tb-select');
        return { h: Math.round((${TOUCH_AREA})(b).h), right: Math.round(r.right), vw: innerWidth, clipped: b.scrollWidth > b.clientWidth + 3, value: w.dataset.value, text: b.getAttribute('aria-label'), options: w.querySelectorAll('[role=menuitemcheckbox]').length, checked: [...w.querySelectorAll('[role=menuitemcheckbox][aria-checked=true]')].map(i => i.dataset.filter), pillsShown: !!pills && pills.getClientRects().length > 0, side: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
        await ev(`document.documentElement.style.fontSize = '200%'; true`);
        await seed(ev, TEAM); await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`); await openTeam(ev, waitFor, TEAM); await settle(500);
        let heights = [];
        for (const tab of ['Goals', 'Tasks']) {
            await S.run(`${tab} at 390 px and 200% text: the State menu is one button, 44 px, whole on the screen, nothing scrolls sideways`, async () => {
                await goTab(ev, settle, tab); await settle(300);
                const r = await sel(); assert.ok(r, 'the State menu'); assert.equal(r.pillsShown, false, 'no strip of pills nor select is shown');
                assert.ok(r.h >= 43.5, `the button is a 44 px target (${r.h})`); assert.ok(r.right <= r.vw && !r.clipped, `whole on the screen, its words not clipped: ${JSON.stringify(r)}`); assert.ok(r.options >= 5, `it holds every state (${r.options})`); assert.ok(r.side <= 0, `nothing scrolls sideways (${r.side})`); heights.push(String(r.h));
            });
        }
        await S.run('the Goals and Tasks State menus are the same height', async () => { assert.equal(heights[0], heights[1], `Goals ${heights[0]} and Tasks ${heights[1]}`); });
        await S.run('a state chosen in the Tasks State menu is the checked choice, and the button names it', async () => {
            await ev(require('./helpers/filter_menu').pickFilterJs('done', '#team-page-view [role=tabpanel]:not([hidden])')); await settle(500);
            const r = await sel();
            assert.deepEqual(r.checked, ['done'], `Done is the one checked choice: ${JSON.stringify(r)}`); assert.equal(r.value, 'done'); assert.ok(/: Done$/.test(r.text), `and the button names it (${r.text})`);
        });
        await removeBoards(ev, [TEAM]); S.finish();
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
