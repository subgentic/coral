// The team page's tab strip is ONE row at 390 and at 1280, in dark and light (task #22592): team mock v4 shows one row with the extra tabs under More, and a phone showed three rows of tabs.
// At 390 the strip shows its first tabs and More, the rest are in More's menu; at 1280 every tab is in the row and there is no More. Real seeded team.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const TEAM = `qa-onerow-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
        await seed(ev, TEAM);
        for (const width of [1280, 390]) for (const theme of ['dark', 'light']) {
            const label = `${width} ${theme}`;
            try {
                await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
                await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
                await openTeam(ev, waitFor, TEAM); await settle(700);
                await ev(`document.documentElement.setAttribute('data-theme', '${theme}')`); await settle(300);
                const m = await ev(`(() => { const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
                    const row = document.getElementById('team-tabs-row'), tabs = [...row.querySelectorAll('.team-tab')].filter(vis), more = document.getElementById('team-tab-more');
                    const tops = [...new Set(tabs.map(t => Math.round(t.getBoundingClientRect().top)))], r = row.getBoundingClientRect();
                    return { n: tabs.length, tops, rowH: Math.round(r.height), moreShown: vis(more), moreTop: vis(more) ? Math.round(more.getBoundingClientRect().top) : null,
                        names: tabs.map(t => t.textContent.replace(/\\s+/g, ' ').trim()), hidden: [...row.querySelectorAll('.team-tab')].filter(t => !vis(t)).map(t => t.dataset.tab), sideways: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
                assert.ok(m.n >= 3, label + ': tabs are drawn: ' + JSON.stringify(m));
                assert.ok(Math.max(...m.tops) - Math.min(...m.tops) <= 2, label + ': every tab is on one row: ' + JSON.stringify(m));
                assert.ok(m.rowH <= 56, label + ': the tab row is one tab high: ' + JSON.stringify(m));
                assert.ok(!m.sideways, label + ': no sideways scroll: ' + JSON.stringify(m));
                if (width === 390) {
                    assert.ok(m.moreShown, label + ': More is in the row: ' + JSON.stringify(m));
                    assert.equal(m.moreTop === null ? null : Math.abs(m.moreTop - m.tops[0]) <= 12, true, label + ': More is on the same row as the tabs: ' + JSON.stringify(m));
                    assert.ok(m.hidden.length >= 1, label + ': the rest of the tabs are behind More: ' + JSON.stringify(m));
                    await ev(`document.getElementById('team-tab-more').click()`); await settle(300);
                    const menu = await ev(`[...document.querySelectorAll('.team-tabs-more-menu > button')].map(b => b.textContent.replace(/\\s+/g, ' ').trim())`);
                    assert.ok(menu.length >= m.hidden.length, label + ': More\'s menu holds the tabs the row left out: ' + JSON.stringify({ menu, hidden: m.hidden }));
                    await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await settle(150);
                } else assert.ok(!m.moreShown, label + ': a desktop shows every tab, no More: ' + JSON.stringify(m));
                if (process.env.CORAL_SCREENSHOT_DIR) { require('fs').mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); require('fs').writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/tabs-${width}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            } catch (e) { failures.push(label + ': ' + (e.message || e).split('\n')[0]); }
        }
        assert.deepEqual(failures, []);
        console.log('PASS the team tab strip is one row with More at 390 and 1280, dark and light');
    } finally { await removeBoards(ev, [TEAM]).catch(() => { }); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
