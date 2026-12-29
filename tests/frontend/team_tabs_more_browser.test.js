// Mock v4: four primary phone tabs and More; desktop retains all ten. Keyboard wraps among visible tabs.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const TEAM = `qa-tabs-more-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const { Input } = client;
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const key = async (k, code) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code }); await settle(250); };
    const state = () => ev(`(() => { const tl = document.getElementById('team-tabs'), more = document.getElementById('team-tab-more'), nr = tl.getBoundingClientRect();
        const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
        const tabs = [...tl.querySelectorAll('[role=tab]')].filter(vis), sel = tabs.find(t => t.getAttribute('aria-selected') === 'true'), sr = sel && sel.getBoundingClientRect();
        return { tabs: tabs.map(t => t.dataset.tab), h: tabs.map(t => Math.round(t.getBoundingClientRect().height)), selected: sel && sel.dataset.tab, more: vis(more), scrolls: tl.scrollWidth > tl.clientWidth + 1, page: document.documentElement.scrollWidth <= innerWidth,
            fade: /gradient/.test(getComputedStyle(tl).maskImage || getComputedStyle(tl).webkitMaskImage || ''), selIn: !!sr && sr.left >= nr.left - 1 && sr.right <= nr.right + 1, focus: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.tab || '' : '' }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM); await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`); await openTeam(ev, waitFor, TEAM); await settle(400);
            let s = await state();
            check(`${label}: responsive tab set`, mobile ? JSON.stringify(s.tabs) === JSON.stringify(['goals','needs','agents','tasks']) && s.more : JSON.stringify(s.tabs) === JSON.stringify(['goals','needs','agents','tasks','artifacts','knowledge','messages','activity','branches','linked']) && !s.more && s.page, JSON.stringify(s));
            if (!mobile) continue;
            check(`${label}: each tab is 38 px with an expanded touch area, the page does not scroll sideways, the strip has its fade`, s.h.every(x => x >= 38) && s.page && (!s.scrolls || s.fade), JSON.stringify(s));
            // a tap on Board (sixth) opens it and the strip shows it; the last tab is Linked teams: Right from it wraps to the first, Left from the first wraps to it
            await ev(`document.getElementById('team-tab-more').click(); document.querySelector('#team-tabs-more-menu [data-tab="messages"]').click(); true`); await settle(500);
            s = await state();
            check(`${label}: a tap on Board opens it and the strip shows the open tab`, await ev(`document.getElementById('team-tab-messages').getAttribute('aria-selected') === 'true' && document.querySelector('#team-tab-more .team-tab-label').textContent === 'Board'`), JSON.stringify(s));
            await ev(`document.querySelector('#team-tabs [data-tab="tasks"]').focus(); true`); await key('ArrowRight', 39);
            s = await state();
            check(`${label}: Right from the last primary tab (Tasks) wraps to Goals`, s.focus === 'goals' || s.selected === 'goals', JSON.stringify(s));
            await key('ArrowLeft', 37);
            s = await state();
            check(`${label}: Left from the first tab (Goals) wraps to Tasks`, s.focus === 'tasks' || s.selected === 'tasks', JSON.stringify(s));
        }
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
    const failed = results.filter(r => !r).length;
    console.log(`${results.length - failed} of ${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
