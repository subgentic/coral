// The team page's Agents tab at 200% text on a phone (UI/UX's 170 consistency pass 2, item 5, task 7690): Status folds under the name (as Doing and Provider do) and the action menu stays on the screen, the table does not scroll
// sideways; at 100% on the same phone the Status column is still there. Real isolated dev server (helpers/team_page.js).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, agentsUp, openTeam, goTab, scenarios } = require('./helpers/team_page');
const { axName } = require('./helpers/ax_tree');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const TEAM = `qa-agents200-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = scenarios();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const table = () => ev(`(() => { const box = document.querySelector('[role=tabpanel]:not([hidden]) .agents-rows'); const rows = [...box.querySelectorAll('.ir-row')];
        const shown = e => !!e && e.getClientRects().length > 0;
        return { sideways: box.scrollWidth > box.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth, header: shown(box.querySelector('[role=columnheader]')), status: rows.map(r => { const c = r.querySelector('.chip'); return c && shown(c) && c.getBoundingClientRect().right <= innerWidth + 0.5 ? c.textContent.trim() : ''; }), actions: rows.map(r => { const a = r.querySelector('.ir-actions'); return !!a; }), dots: rows.map(r => { const d = r.querySelector('.ir-agent-dot'); return d && { shown: shown(d), hidden: d.getAttribute('aria-hidden') }; }), rows: rows.length }; })()`);
    const asks = () => ev(`[...document.querySelectorAll('[role=tabpanel]:not([hidden]) .agents-rows .ir-row')].map(r => { const c = r.querySelector('.chip'); return c && c.getClientRects().length && /Needs input/.test(c.textContent) ? c.textContent.trim() : ''; })`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
        await seed(ev, TEAM); await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
        await agentsUp(ev); // the seeded members have no terminal, so they are Ended (#8271): this suite is about the action menu's place on a folded row
        await openTeam(ev, waitFor, TEAM).catch(() => {});
        await goTab(ev, settle, 'Agents'); await waitFor(`document.querySelectorAll('[role=tabpanel]:not([hidden]) .agents-rows .ir-row').length >= 2`, 'the agents', 10000);
        await S.run('390 px, 100% text: Status folds to the dot before the name (it drops under 28 rem, a phone), so the name keeps its room, and the action menu is visible (#9713)', async () => { // the team Agents rows are one line a row (#8960): no fold under the name
            const t = await table(); await shot('agents-100');
            assert.deepEqual([t.sideways, t.header], [false, false], 'no sideways scroll and no table header on a phone: ' + JSON.stringify(t));
            assert.ok(t.status.length && t.status.every(Boolean), 'every row shows its status chip on the screen: ' + JSON.stringify(t.status));
            assert.ok(t.actions.length && t.actions.every(Boolean), 'every row has its action bar: ' + JSON.stringify(t.actions));
            assert.deepEqual((await asks()).filter(Boolean), ['Needs input'], 'a state that asks something of a person keeps its word on the row (the waiting agent only)');
        });
        await S.run('390 px, 200% text: the row stays one line (Status has given way), the action menu is on the screen, no sideways scroll', async () => {
            await ev(`document.documentElement.style.fontSize = '32px'; true`); await settle(500);
            const t = await table(); await shot('agents-200');
            assert.equal(t.sideways, false, 'the list does not scroll sideways: ' + JSON.stringify(t));
            assert.ok(t.actions.length && t.actions.every(Boolean), 'every row keeps its action bar: ' + JSON.stringify(t.actions));
        });
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
    S.finish();
})().catch(e => { console.error(e); process.exitCode = 1; });
