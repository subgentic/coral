// #25710 (the Operator, from a photo): a plain terminal (no agent CLI) whose shell was gone showed Wake and Sleep at a hover, and its "Terminal gone" chip wrapped under them, so
// the rows below jumped. A terminal has no conversation to resume: it is never put to sleep. Its row offers Restart (a fresh shell in its folder) and Remove, in the chip's
// place at a hover, so the row keeps its height; its menu has no Sleep or Wake. A terminal an older Coral filed under sleeping shows the same way (no migration).
// Drives Chrome over CDP through agent_view_harness.js; run_cdp_suites.mjs finds CDP suites by that name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const GONE = 'term-gone-id', OLD = 'term-old-id';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.clear(); true`);
        await ev(`(() => {
            const m = window.__m;
            for (const id of Object.keys(m.agents)) delete m.agents[id];
            m.add('awake-above', 'A', 3, { sleeping: false });
            m.add('term-gone', 'Terminal 4', 0, { sleeping: true, agent_type: 'terminal', sleep_reason: 'terminal_gone', display_name: 'Terminal 4' });
            m.add('term-old', 'Terminal 5', 0, { sleeping: true, agent_type: 'terminal', display_name: 'Terminal 5' }); // filed under plain sleeping by an older Coral
            m.add('pair-a', 'Terminal 6', 0, { sleeping: true, agent_type: 'terminal', sleep_reason: 'terminal_gone', board_project: 'pair', display_name: 'Terminal 6' }); // two gone terminals in one team: no bulk Sleep for them
            m.add('pair-b', 'Terminal 7', 0, { sleeping: true, agent_type: 'terminal', sleep_reason: 'terminal_gone', board_project: 'pair', display_name: 'Terminal 7' });
            m.add('awake-below', 'B', 3, { sleeping: false });
            m.add('awake-last', 'C', 3, { sleeping: false });
            T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a));
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);
        const row = id => `document.querySelector('#live-sessions-list .session-group-item[data-session-id="${id}"], #mobile-session-list .session-group-item[data-session-id="${id}"]')`;
        const words = id => ev(`(() => { const li = ${row(id)}; if (!li) return null; const els = [...li.querySelectorAll('.session-name-row .terminal-gone-chip, .session-name-row .chip, .session-name-row > .btn')];
            return { all: els.map(e => e.textContent.trim()).filter(Boolean), shown: els.filter(e => e.getClientRects().length > 0).map(e => e.textContent.trim()).filter(Boolean) }; })()`);
        const redraw = () => ev(`(() => { T.state.liveSessions = Object.values(window.__m.agents).map(a => window.__m.entry(a)); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`); // a poll: fresh rows from the feed

        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await redraw();
            for (const id of [GONE, OLD]) {
                await waitFor(`(() => { const c = ${row(id)}?.querySelector('.terminal-gone-chip'); return !!c && c.getClientRects().length > 0; })()`, `${id}: its Terminal gone chip at ${width}`, 5000);
                const w = await words(id);
                assert.deepEqual(w.shown, ['Terminal gone'], `${width} ${id}: at rest one word, Terminal gone: ${JSON.stringify(w)}`);
                assert.deepEqual(w.all.filter(t => t !== 'Terminal gone').sort(), ['Remove', 'Restart'], `${width} ${id}: Restart and Remove, never Wake or Sleep: ${JSON.stringify(w)}`);
            }
            const tip = await ev(`${row(GONE)}.querySelector('.terminal-gone-chip').title`);
            assert.equal(tip, 'This terminal is gone. Click to open a fresh shell in its folder.', `${width}: the chip says what a click does`);
        }
        await waitFor(`!!document.querySelector('.session-group-item[data-session-id="pair-a-id"]') && !!document.querySelector('.session-group-item[data-session-id="pair-b-id"]')`, 'the two gone terminals of one team are drawn', 5000);
        assert.equal(await ev(`document.querySelectorAll('[data-on-click="agent-sleep-gone"]').length`), 0, 'two gone terminals in one team get no "Sleep N terminal-gone agents" action');
        console.log('   ✓ a gone terminal (and one an older Coral filed under sleeping) shows Terminal gone with Restart and Remove, no Wake or Sleep, at 1280 and 390; two in one team get no bulk Sleep');

        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await redraw();
        // Each row's top against the first row's, and its height: a row that grows on the hover moves every row below it; the page settling after the 390 pass, or a team's
        // header above the first row finishing its own draw (the whole list sliding a few pixels), is not a row moving.
        const rects = () => ev(`(() => { const rows = [...document.querySelectorAll('#live-sessions-list .session-group-item')], top = rows[0].getBoundingClientRect().top; return rows.map(li => { const r = li.getBoundingClientRect(); return li.dataset.sessionId + ':' + Math.round((r.top - top) * 10) / 10 + ':' + Math.round(r.height * 10) / 10; }).join('|'); })()`);
        await waitFor(`(() => { const a = [...document.querySelectorAll('#live-sessions-list .session-group-item')].map(li => li.getBoundingClientRect().height).join(); const same = window.__settle === a; window.__settle = a; return same; })()`, 'the rows settle at 1280 (two equal reads)', 4000);
        const rest = await rects();
        const box = await ev(`(() => { const r = ${row(GONE)}.getBoundingClientRect(); return { x: r.left + r.width / 3, y: r.top + r.height / 2 }; })()`);
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: box.x, y: box.y });
        await waitFor(`(() => { const b = ${row(GONE)}.querySelector('.btn[data-mode="restart"]'); return !!b && b.getClientRects().length > 0; })()`, 'Restart shows at the hover', 4000);
        const hovered = await words(GONE);
        assert.deepEqual(hovered.shown.sort(), ['Remove', 'Restart'], `at a hover Restart and Remove take the chip's place: ${JSON.stringify(hovered)}`);
        const atHover = await rects();
        await redraw(); const poll1 = await rects();
        await redraw(); const poll2 = await rects();
        assert.equal(atHover, rest, 'the hover moves no row (the hovered one keeps its height): ' + JSON.stringify({ rest, atHover }));
        assert.equal(poll1, rest, 'a poll during the hover moves no row: ' + JSON.stringify({ rest, poll1 }));
        assert.equal(poll2, rest, 'a second poll moves no row: ' + JSON.stringify({ rest, poll2 }));
        console.log('   ✓ hovering the gone terminal and two polls move no row: ' + rest);

        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: 790 });
        const menuId = await ev(`(() => { const b = ${row(GONE)}.querySelector('.sidebar-kebab-btn'); b.click(); return b.getAttribute('aria-controls'); })()`);
        await waitFor(`(() => { const m = document.getElementById(${JSON.stringify(menuId)}); return !!m && m.querySelectorAll('.menu-item').length > 0; })()`, 'the gone terminal menu', 4000);
        const menu = await ev(`[...document.getElementById(${JSON.stringify(menuId)}).querySelectorAll('.menu-item')].map(e => e.textContent.trim())`);
        assert.ok(menu.some(t => /^Restart/.test(t)) && menu.includes('Stop agent'), `its menu is a terminal's: Restart, and Stop takes it off the list: ${JSON.stringify(menu)}`);
        assert.ok(!menu.some(t => /^(Sleep|Wake)$|auto-sleep/.test(t)), `its menu has no Sleep, Wake or auto-sleep: ${JSON.stringify(menu)}`);
        console.log('   ✓ its menu: ' + menu.join(', '));

        // A phone: no hover, and opening the row's menu (focus inside the row) keeps the one word; the actions are in the menu.
        await ev(`document.body.click(); true`);
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await redraw();
        const phoneRow = `document.querySelector('#mobile-session-list .session-group-item[data-session-id="${GONE}"], #live-sessions-list .session-group-item[data-session-id="${GONE}"]')`;
        await waitFor(`(() => { const li = ${phoneRow}; return !!li && li.getClientRects().length > 0; })()`, 'the gone terminal row at 390', 5000);
        const phoneRest = await ev(`Math.round(${phoneRow}.getBoundingClientRect().height)`);
        await ev(`(() => { ${phoneRow}.querySelector('.sidebar-kebab-btn').click(); return true; })()`);
        await waitFor(`${phoneRow}.matches(':focus-within')`, 'focus inside the row with its menu open at 390', 4000);
        const phoneShown = await ev(`[...${phoneRow}.querySelectorAll('.session-name-row .terminal-gone-chip, .session-name-row > .btn')].filter(e => e.getClientRects().length > 0).map(e => e.textContent.trim()).filter(Boolean)`);
        assert.deepEqual(phoneShown, ['Terminal gone'], `390 with its menu open: the row keeps the one word: ${JSON.stringify(phoneShown)}`);
        assert.equal(await ev(`Math.round(${phoneRow}.getBoundingClientRect().height)`), phoneRest, '390: opening the menu keeps the row height');
        console.log('   ✓ at 390 opening its menu keeps the row to Terminal gone, same height');
        console.log('\nAll terminal-never-sleeps checks passed');
    } finally {
        await client.close();
    }
})().catch(err => { console.error(err); process.exit(1); });
