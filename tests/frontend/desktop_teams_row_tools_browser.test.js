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
            const p = await ev(`(() => { const r = e => e.getBoundingClientRect(), row = document.querySelector('.desktop-team-row'), open = row.querySelector('[data-on-click="desktop-team-open"]'), name = open.querySelector('strong');
                const icon = row.querySelector('.desktop-team-tools .sidebar-kebab-btn'), glyph = icon.querySelector('svg'), fold = row.querySelector('.desktop-team-fold'), summary = open.querySelector('small:not(.desktop-team-model):not(.desktop-team-pulse)');
                const mid = b => (b.top + b.bottom) / 2, n = r(name), g = r(glyph), i = r(icon), s = r(summary), o = r(open);
                return { nameMid: Math.round(mid(n)), glyphMid: Math.round(mid(g)), nameRight: Math.round(n.right), iconLeft: Math.round(i.left), summaryRight: Math.round(s.right), summaryTop: Math.round(s.top), iconBottomGlyph: Math.round(g.bottom), openRight: Math.round(o.right),
                    text: summary.textContent, foldLeft: Math.round(r(fold).left), area: (${TOUCH_AREA})(icon) }; })()`);
            if (width === 1280 && !side) await shot('desktop-teams-row-tools-1280');
            assert.ok(Math.abs(p.glyphMid - p.nameMid) <= 3, at + 'the team menu (⋯) is level with the team name, on its line ' + JSON.stringify(p));
            assert.ok(p.nameRight <= p.iconLeft, at + 'the name stops before the icons ' + JSON.stringify(p));
            assert.ok(p.summaryTop >= p.iconBottomGlyph - 1, at + 'the context line starts under the icons\' line ' + JSON.stringify(p));
            assert.ok(p.summaryRight > p.iconLeft + 20, at + 'the context line runs on beneath the icons, the row\'s full width, not stopped at them ' + JSON.stringify(p));
            assert.ok(p.iconLeft < p.foldLeft, at + '⋯ is left of the chevron ' + JSON.stringify(p));
            assert.ok(p.area.w >= 43.5 && p.area.h >= 43.5, at + '⋯ is a 44 px target ' + JSON.stringify(p));
            // keyboard order: the row, then the team menu, then the chevron (the people icon is gone: Open team page is the menu's first item, task #26605)
            const order = await ev(`[...document.querySelector('.desktop-team-line').querySelectorAll(':scope > button, .desktop-team-tools > button, .desktop-team-tools .sidebar-kebab-btn')].map(b => b.dataset.onClick)`);
            assert.deepEqual(order, ['desktop-team-open', 'kebab-toggle', 'desktop-team-fold'], at + 'Tab order ' + JSON.stringify(order));
        }
    } finally { await client.close(); }
    console.log('PASS desktop Teams row: the icons on the name line, the lines under it full width (1280, 310 px sidebar)');
})().catch(e => { console.error(e); process.exit(1); });
