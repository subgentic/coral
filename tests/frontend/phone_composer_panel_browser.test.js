// The phone's agent view (#7063, UI/UX's #7059 findings 4, 5 and 6): one side-panel toggle (the agent bar's) while an agent is on screen, the team reminder behind Send options
// (a caret beside the one round Send, as on a desktop), the model and thinking chips saying what they hold when it is a default ("Model: ...", "Thinking: Default"), and the panel's open tab
// saying its name beside its icon. Drives Chrome over CDP through agent_view_harness.js against an isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const S = `(window.__coralStatic || '/static/')`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shown = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        console.log('1. one side-panel toggle: the agent bar\'s while an agent is on screen');
        await ev(`window.__m.add('pc-a', 'A', 3, { sleeping: false, session_id: 'pc-a-id', board_project: 'pcteam' }); window.selectLiveSession('pc-a', 'claude', 'pc-a-id', 'local'); true`);
        await waitFor(`document.querySelector('#mobile-send-btn')?.getClientRects().length > 0`, 'the agent view', 10000);
        await ev(`document.getElementById('agent-bar-more').click(); true`); // under 640 px the panel toggle is on the line under the row, behind ⋯ (#11056)
        await waitFor(`document.getElementById('popout-panel-toggle-btn').getBoundingClientRect().width > 0`, 'the toggle under the row', 4000);
        assert.equal(await shown('#popout-panel-toggle-btn'), true, 'the agent bar has the toggle');
        assert.equal(await shown('#panel-toggle-btn'), false, 'and the top bar\'s is gone');
        const toggles = await ev(`[...document.querySelectorAll('#panel-toggle-btn, #popout-panel-toggle-btn, .session-panel-toggle-btn')].filter(e => e.getClientRects().length > 0).length`);
        assert.equal(toggles, 1, 'one toggle on screen');
        console.log('2. the team reminder (and Model and thinking) are behind Send options');
        assert.equal(await ev(`!document.querySelector('.mobile-send-team-btn')`), true, 'no second round button beside Send');
        assert.equal(await shown('.mobile-send-options-btn'), true);
        assert.equal(await ev(`document.querySelector('.mobile-send-options-btn').getAttribute('aria-label')`), 'Model, thinking and send options');
        assert.equal(await shown('.mobile-send-menu'), false, 'closed');
        await ev(`document.querySelector('.mobile-send-options-btn').click(); true`);
        await waitFor(`getComputedStyle(document.querySelector('.mobile-send-menu')).display !== 'none'`, 'the menu', 3000);
        // under 640 px the Model and thinking choice is the first item (#9021); Keys is the terminal view's
        assert.deepEqual(await ev(`[...document.querySelectorAll('.mobile-send-menu .send-menu-item')].filter(b => b.getClientRects().length).map(b => b.textContent.trim())`), ['Model and thinking', 'Artifacts > Add files', 'Send and remind about team messages']);
        assert.equal(await ev(`(() => { const m = document.querySelector('.mobile-send-menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth && m.top >= 0; })()`), true, 'inside the screen');
        await ev(`document.querySelector('.mobile-send-options-btn').click(); true`);
        console.log('2b. at 200% text the menu stays on the screen and wraps');
        await ev(`document.documentElement.style.fontSize = '32px'; true`);
        await ev(`document.querySelector('.mobile-send-options-btn').click(); true`);
        await waitFor(`getComputedStyle(document.querySelector('.mobile-send-menu')).display !== 'none'`, 'the menu at 200%', 3000);
        const big = await ev(`(() => { const m = document.querySelector('.mobile-send-menu').getBoundingClientRect(); const b = document.querySelector('.mobile-send-options-btn').getBoundingClientRect(); const i = document.querySelector('.mobile-send-menu [data-on-click="send-menu-team"]'); return { left: m.left, right: m.right, top: m.top, vw: innerWidth, btnRight: b.right, itemW: i.getBoundingClientRect().width, scrollW: i.scrollWidth, text: i.textContent.trim() }; })()`);
        assert.ok(big.left >= 0 && big.right <= big.vw && big.top >= 0, 'the menu is wholly on the screen at 200% text: ' + JSON.stringify(big));
        assert.ok(big.scrollW <= big.itemW + 1, 'its words wrap inside it: ' + JSON.stringify(big));
        assert.equal(big.text, 'Send and remind about team messages');
        const zoomItems = await ev(`[...document.querySelectorAll('.mobile-send-menu .send-menu-item')].filter(e=>e.getClientRects().length).map(e=>({text:e.textContent.trim(),width:e.getBoundingClientRect().width,scroll:e.scrollWidth}))`);
        assert.deepEqual(zoomItems.map(e=>e.text), ['Model and thinking', 'Artifacts > Add files', 'Send and remind about team messages'], 'all three choices remain at 200% text');
        assert.ok(zoomItems.every(e=>e.scroll<=e.width+1), 'every choice wraps inside the 200% text menu: '+JSON.stringify(zoomItems));
        await ev(`document.querySelector('.mobile-send-options-btn').click(); document.documentElement.style.fontSize = ''; true`);
        console.log('3. the chips say what they hold when it is a default');
        await ev(`(async () => { const m = await import(${S} + 'model_chip.js'); m.updateModelChip({ session_id: 'pc-a-id', agent_type: 'claude', model: '', thinking: '', thinking_actual: '' }, 'local'); return true; })()`);
        await waitFor(`!document.getElementById('model-chip-bar').hidden`, 'the chip bar', 5000);
        const chips = await ev(`['model-chip', 'thinking-chip'].map(id => { const c = document.getElementById(id); const k = c.querySelector('.model-chip-key'); return { id, key: k && getComputedStyle(k).display !== 'none' ? k.textContent : '', text: c.querySelector('.model-chip-text').textContent, name: c.getAttribute('aria-label'), shown: c.getClientRects().length > 0 }; })`);
        const th = chips.find(c => c.id === 'thinking-chip');
        if (th.shown) { assert.equal(th.key, 'Thinking: ', JSON.stringify(th)); assert.ok(th.name.includes(th.key.trim()) && th.name.includes(th.text), 'label in name: ' + JSON.stringify(th)); }
        const mc = chips.find(c => c.id === 'model-chip');
        assert.equal(mc.text, 'CLI default', 'no model set reads CLI default, not the bare word Model: ' + JSON.stringify(mc));
        assert.ok(/default/i.test(mc.text) ? mc.key === 'Model: ' : mc.key === '', 'a default model says "Model:", a named one does not: ' + JSON.stringify(mc));
        console.log('4. the open tab of the panel says its name');
        await ev(`document.getElementById('popout-panel-toggle-btn').click(); true`);
        await waitFor(`document.querySelector('.agentic-state.mobile-panel-overlay') !== null`, 'the panel', 5000);
        const tab = await ev(`(() => { const t = document.querySelector('.agentic-state.mobile-panel-overlay .agentic-tab.active'); if (!t) return null; const a = getComputedStyle(t, '::after'); const w = t.querySelector('.agentic-tab-word'); return { name: t.getAttribute('aria-label'), content: a.content, word: w && getComputedStyle(w).display !== 'none' ? w.textContent.trim() : '', w: Math.round(t.getBoundingClientRect().width) }; })()`);
        assert.ok(tab, 'a tab is open');
        // its name beside its icon, once: its own word when the strip shows words, else the name drawn after it (task #23363: both read 'Info Info')
        const drawn = tab.content.startsWith('"' + tab.name + '"');
        assert.ok((tab.word === tab.name) !== drawn, `its name is drawn beside its icon, once: ${JSON.stringify(tab)}`);
        console.log('PASS phone composer and panel');
    } finally { await client.close(); }
})().catch(err => { console.error(err); process.exit(1); });
