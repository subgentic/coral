// Task #26532 (the Operator, 16:3xZ: "Lets put these icons on the top row with the team name. Let the other text go underneath."): on the desktop Teams row the Team page icon and the
// fold chevron sat at the right, centred on the whole row, so the context line under the name was cut short beside them ("Compact context: open tasks, t..."). Now, at 1280 and with a narrow
// (310 px) sidebar: the icons are on the name's line (their glyphs level with the name), the name stops before them, and the lines under the name run the row's full width beneath them;
// the team menu (⋯, since task #26605 holding Open team page) is a 44 px target left of the chevron, and Tab goes row, ⋯, chevron. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, side] of [[1280, null], [1280, 310]]) {
            const at = `${width} px, sidebar ${side || 'default'}: `;
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-show-summary', 'true'); ${side ? `localStorage.setItem('coral-sidebar-width', '${side}');` : `localStorage.removeItem('coral-sidebar-width');`} return true; })()`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { window.__m.agents = {};
                for (const [i, name] of ['Orchestrator', 'Backend Dev', 'Frontend Dev'].entries()) window.__m.add(name, name[0], 3, { board_project: 'coral-go-team', display_name: name, board_is_orchestrator: i === 0, sleeping: false });
                T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-opus-5-5', summary: a.name === 'Orchestrator' ? 'Compact context: open tasks, team rules, recent decisions, and what I was last asked' : '' }));
                T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await ev(`(() => { document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`); // the harness's Agents section starts folded (no agents at load)
            await waitFor(`document.querySelectorAll('.desktop-team-row').length === 1 && document.querySelector('.desktop-team-row').getBoundingClientRect().width > 150 && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, at + 'one team row, on screen, with its counts', 8000);
            await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-open"]').focus(), true`); // the tools show on a row holding the focus (task #26605, mock Option 1)
            await waitFor(`Number(getComputedStyle(document.querySelector('.desktop-team-tools .group-kebab-btn')).opacity) === 1`, at + 'the row shows its tools', 4000);
            await ev(framesJs(3));
            const p = await ev(`(() => { const r = e => e.getBoundingClientRect(), row = document.querySelector('.desktop-team-row'), name = row.querySelector('.desktop-team-toggle strong');
                const icon = row.querySelector('.desktop-team-tools .sidebar-kebab-btn'), glyph = icon.querySelector('svg'), fold = row.querySelector('.desktop-team-fold'), pulse = row.querySelector('.desktop-team-pulse'), page = row.querySelector('.desktop-team-open-page');
                const mid = b => (b.top + b.bottom) / 2, n = r(name), g = r(glyph), i = r(icon), s = r(pulse), pg = r(page);
                return { nameMid: Math.round(mid(n)), glyphMid: Math.round(mid(g)), nameRight: Math.round(n.right), pageLeft: Math.round(pg.left), iconLeft: Math.round(i.left), pulseTop: Math.round(s.top), iconBottomGlyph: Math.round(g.bottom), foldLeft: Math.round(r(fold).left), foldMid: Math.round(mid(r(fold))), area: (${TOUCH_AREA})(icon) }; })()`);
            if (width === 1280 && !side) await shot('desktop-teams-row-tools-1280');
            assert.ok(Math.abs(p.glyphMid - p.nameMid) <= 3, at + 'the team menu (⋯) is level with the team name, on its line ' + JSON.stringify(p));
            assert.ok(Math.abs(p.foldMid - p.glyphMid) <= 1, at + '⋯ and the chevron share one baseline ' + JSON.stringify(p));
            assert.ok(p.nameRight <= p.pageLeft + 1 && p.pageLeft < p.iconLeft, at + 'the name, then the Open team page icon, then the icons at the right ' + JSON.stringify(p));
            assert.ok(p.pulseTop >= p.iconBottomGlyph - 1, at + 'the signal line is under the name line ' + JSON.stringify(p));
            assert.ok(p.iconLeft < p.foldLeft, at + '⋯ is left of the chevron ' + JSON.stringify(p));
            assert.ok(p.area.w >= 21.5 && p.area.h >= 23.5, at + '⋯ is a 22 x 24 px target (the approved list, task #27667) ' + JSON.stringify(p));
            const order = await ev(`[...document.querySelector('.desktop-team-line1').querySelectorAll(':scope > button, .desktop-team-tools > button, .desktop-team-tools .sidebar-kebab-btn')].map(b => b.dataset.onClick)`);
            assert.deepEqual(order, ['desktop-team-open', 'desktop-team-page', 'kebab-toggle', 'desktop-team-fold'], at + 'Tab order ' + JSON.stringify(order));
        }
    } finally { await client.close(); }
    console.log('PASS desktop Teams row: the icons on the name line, the lines under it full width (1280, 310 px sidebar)');
})().catch(e => { console.error(e); process.exit(1); });
