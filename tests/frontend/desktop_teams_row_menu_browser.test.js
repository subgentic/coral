// Task #26538 (the Operator: "We've lost the setting from this which actually had a lot of nice features."): the desktop Teams row had only the Team page icon and the chevron; the Agents
// view's team card has a menu (Team settings, Link, Add agent, Sleep or Wake, Reset, Save as template, More...). Now the row has that same menu (group_cards.js teamKebab: the same items and
// handlers) on the name's line left of the chevron (the Team page icon was folded into it as its first item, task #26605): a 44 px button "Team actions for <name>", opened by a click or from the keyboard, and still open after the list is
// drawn again. At 1280 and with a 310 px sidebar. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const key = async k => { const o = { key: k, code: k, windowsVirtualKeyCode: k === 'Enter' ? 13 : 27 }; await client.Input.dispatchKeyEvent({ type: 'keyDown', ...o, ...(k === 'Enter' ? { text: '\r' } : {}) }); await client.Input.dispatchKeyEvent({ type: 'keyUp', ...o }); };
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
                T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-opus-5-5', summary: a.name === 'Orchestrator' ? 'Compact context: open tasks, team rules, recent decisions' : '' }));
                T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await ev(`(() => { document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`); // the harness's Agents section starts folded (no agents at load)
            await waitFor(`document.querySelectorAll('.desktop-team-row').length === 1 && document.querySelector('.desktop-team-row').getBoundingClientRect().width > 150 && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, at + 'one team row, on screen, with its counts', 8000);
            await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-open"]').focus(), true`); // the tools show on a row holding the focus (task #26605, mock Option 1)
            await waitFor(`Number(getComputedStyle(document.querySelector('.desktop-team-tools .group-kebab-btn')).opacity) === 1`, at + 'the row shows its tools', 4000);
            await ev(framesJs(3));
            const p = await ev(`(() => { const r = e => e.getBoundingClientRect(), row = document.querySelector('.desktop-team-row'), btn = row.querySelector('.desktop-team-tools .sidebar-kebab-btn'), name = row.querySelector('.desktop-team-head strong');
                if (!btn) return { missing: true, tools: [...row.querySelectorAll('.desktop-team-line button')].map(b => b.dataset.onClick) };
                const svg = r(btn.querySelector('svg')), n = r(name), mid = b => (b.top + b.bottom) / 2;
                return { label: btn.getAttribute('aria-label'), area: (${TOUCH_AREA})(btn), level: Math.round(mid(svg) - mid(n)), visible: getComputedStyle(btn).opacity !== '0' && getComputedStyle(btn).visibility !== 'hidden',
                    order: [...row.querySelectorAll('.desktop-team-line > button, .desktop-team-tools button.sidebar-kebab-btn, .desktop-team-tools > button')].map(b => b.dataset.onClick), nameRight: Math.round(n.right), toolsLeft: Math.round(r(row.querySelector('.desktop-team-tools')).left),
                    why: { opacity: getComputedStyle(btn).opacity, visibility: getComputedStyle(btn).visibility, focused: document.activeElement?.id || document.activeElement?.dataset?.onClick || document.activeElement?.tagName, focusWithin: row.matches(':focus-within'), hover: row.matches(':hover'), pageFocus: document.hasFocus(), rowSame: row.isConnected } }; })()`);
            assert.ok(!p.missing, at + 'the row has the team menu button ' + JSON.stringify(p));
            assert.equal(p.label, 'Team actions for coral-go-team', at + 'its name ' + JSON.stringify(p));
            assert.ok(p.area.w >= 43.5 && p.area.h >= 43.5, at + 'a 44 px target ' + JSON.stringify(p));
            assert.ok(p.visible && Math.abs(p.level) <= 3, at + 'shown, on the name line ' + JSON.stringify(p));
            assert.deepEqual(p.order, ['desktop-team-open', 'kebab-toggle', 'desktop-team-fold'], at + 'Tab order: row, menu, chevron (Open team page is in the menu, task #26605) ' + JSON.stringify(p));
            assert.ok(p.nameRight <= p.toolsLeft, at + 'the name stops before the icons ' + JSON.stringify(p));
            // from the keyboard: focus the button, Enter opens the menu with the Agents view's items and handlers
            await ev(`document.querySelector('.desktop-team-tools .sidebar-kebab-btn').focus(), true`);
            await key('Enter');
            await waitFor(`(() => { const m = document.querySelector('.desktop-team-tools .sidebar-kebab-menu'); return m && m.style.display !== 'none' && getComputedStyle(m).visibility !== 'hidden'; })()`, at + 'Enter opens the team menu', 4000);
            const items = await ev(`[...document.querySelector('.desktop-team-tools .sidebar-kebab-menu').querySelectorAll('.overflow-menu-item')].filter(i => i.getClientRects().length).map(i => [i.textContent.replace(/\\s+/g, ' ').trim(), i.dataset.onClick, i.dataset.board || ''])`);
            const acts = items.map(i => i[1]);
            assert.equal(items[0]?.[1], 'desktop-team-page', at + 'Open team page is the menu\'s first item (task #26605) ' + JSON.stringify(items));
            for (const a of ['team-working-mode', 'team-add-agent', 'team-sleep', 'team-reset', 'team-save', 'team-menu-more']) assert.ok(acts.includes(a), at + 'the menu has ' + a + ' ' + JSON.stringify(items));
            assert.ok(items.filter(i => i[1] !== 'team-menu-more' && i[1] !== 'desktop-team-page' && i[2]).every(i => i[2] === 'coral-go-team'), at + 'its items act on this team ' + JSON.stringify(items));
            assert.ok(items.some(i => /Team settings$/.test(i[0])) && items.some(i => i[0] === 'Sleep team'), at + 'the item words ' + JSON.stringify(items));
            const inView = await ev(`(() => { const b = document.querySelector('.desktop-team-tools .sidebar-kebab-menu').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth + 1 && b.top >= 0 && b.height > 40; })()`);
            assert.ok(inView, at + 'the open menu is on screen');
            if (width === 1280 && !side) await shot('desktop-teams-row-menu-open-1280');
            // the list is drawn again (a count changes): the menu stays open
            await ev(`(() => { T.state.liveSessions = T.state.liveSessions.map(s => s.display_name === 'Backend Dev' ? { ...s, working: true } : s); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await waitFor(`/1 working/.test(document.querySelector('.desktop-team-pulse')?.textContent || '')`, at + 'the row is drawn again with the new count', 4000);
            await waitFor(`(() => { const m = document.querySelector('.desktop-team-tools .sidebar-kebab-menu'); return m && m.style.display !== 'none' && document.querySelector('.desktop-team-tools .sidebar-kebab-btn').getAttribute('aria-expanded') === 'true'; })()`, at + 'the team menu is still open after the redraw', 4000);
            await key('Escape');
            await waitFor(`document.querySelector('.desktop-team-tools .sidebar-kebab-menu').style.display === 'none'`, at + 'Escape closes it', 4000);
        }
    } finally { await client.close(); }
    console.log('PASS desktop Teams row: the team menu on the name line, from the keyboard, kept across a redraw (1280, 310 px sidebar)');
})().catch(e => { console.error(e); process.exit(1); });
