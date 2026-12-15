// Task #26577 (the Operator: "No easy way to reorder teams, probably a drag and drop would be helpful."): the Agents sidebar's Teams view puts a team where the person drags it by its grip, or moves it
// with Alt+Up / Alt+Down on the row or Move Up / Move Down in its menu. The order is the one saved `group_order` setting (the classic Agents list's own), so it is still there after a reload, and a team
// that is not drawn (asleep) keeps its place on the list. At 1280 with a mouse; the grip is a 44 px high button. Isolated dev server, the harness's stand-in agents. The setting is put back at the end.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const TEAMS = ['alpha', 'beta', 'gamma', 'delta'];
    const order = () => ev(`[...document.querySelectorAll('#live-sessions-list .desktop-team-row [data-on-click="desktop-team-open"]')].map(b => b.dataset.team)`);
    const saved = () => ev(`fetch('/api/settings').then(r => r.json()).then(j => JSON.parse(j.settings.group_order || '[]'))`);
    const mouse = (type, x, y) => client.Input.dispatchMouseEvent({ type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1 });
    const center = sel => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, top: r.top, bottom: r.bottom }; })()`);
    const load = async () => {
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
        await waitFor(`!!window.__liveListServed`, 'the page has read its list');
        await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-row').length === ${TEAMS.length} && [...document.querySelectorAll('#live-sessions-list .desktop-team-row')].every(r => r.getClientRects().length)`, 'the team rows are drawn');
        await ev(framesJs(3));
    };
    const key = async (k, alt) => { const o = { key: k, code: k, windowsVirtualKeyCode: k === 'ArrowUp' ? 38 : 40, modifiers: alt ? 1 : 0 }; await client.Input.dispatchKeyEvent({ type: 'rawKeyDown', ...o }); await client.Input.dispatchKeyEvent({ type: 'keyUp', ...o }); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-desktop-agent-view', 'teams'); } catch {} const Real = window.WebSocket; function Dead(u) { this.url = String(u); this.readyState = 0; } Dead.prototype.send = Dead.prototype.close = Dead.prototype.addEventListener = Dead.prototype.removeEventListener = function () {}; function W(u, p) { return /\\/ws\\/(coral|terminal)/.test(String(u)) ? new Dead(u) : p === undefined ? new Real(u) : new Real(u, p); } W.prototype = Real.prototype; W.CONNECTING = 0; W.OPEN = 1; W.CLOSING = 2; W.CLOSED = 3; window.WebSocket = W;
            window.__qaSeed = ${JSON.stringify(TEAMS)}.flatMap(team => ['Orchestrator', 'Developer'].map((role, i) => ({ name: team + '-' + role, prefix: team[0].toUpperCase(), n: 3, sleeping: false, display_name: role, board_project: team, board_is_orchestrator: i === 0 })));` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
        await load();
        await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_order: '[]' }) }).then(r => r.ok)`);
        await load();
        const first = await order();
        assert.deepEqual([...first].sort(), [...TEAMS].sort(), 'every team is drawn once ' + JSON.stringify(first));

        // the grip: a real button, first on the row, a 44 px high target, named for the team
        const grip = await ev(`(() => { const row = document.querySelector('#live-sessions-list .desktop-team-row'), g = row.querySelector('.team-grip'), r = g && g.getBoundingClientRect(); return g ? { first: row.querySelector('.desktop-team-line').firstElementChild === g, h: r.height, w: r.width, label: g.getAttribute('aria-label'), tag: g.tagName } : null; })()`);
        assert.ok(grip && grip.first && grip.tag === 'BUTTON' && grip.h >= 43.5 && grip.w >= 24 && /^Move /.test(grip.label), 'the grip leads the row ' + JSON.stringify(grip));

        // drag the last team's grip above the first: a mouse over the row shows the grip, the drop saves the order
        const last = first[first.length - 1];
        await mouse('mouseMoved', 5, 5);
        const rowSel = k => `#live-sessions-list .desktop-team-row:has([data-team="${k}"])`;
        const g0 = await center(`${rowSel(last)} .team-grip`), top = await center(rowSel(first[0]));
        await mouse('mouseMoved', g0.x, g0.y); await mouse('mousePressed', g0.x, g0.y);
        for (let i = 1; i <= 8; i++) await mouse('mouseMoved', g0.x, g0.y + (top.top + 4 - g0.y) * i / 8);
        const during = await ev(`({ dragging: document.querySelectorAll('.team-dragging').length, drop: document.querySelectorAll('.team-drop-before').length })`);
        assert.deepEqual(during, { dragging: 1, drop: 1 }, 'the carried row is marked and a line shows where it lands ' + JSON.stringify(during));
        await shot('team-order-dragging-1280');
        await mouse('mouseReleased', g0.x, top.top + 4);
        const dragged = [last, ...first.slice(0, -1)];
        await waitFor(`${JSON.stringify(dragged)}.join() === [...document.querySelectorAll('#live-sessions-list .desktop-team-row [data-on-click="desktop-team-open"]')].map(b => b.dataset.team).join()`, 'the dragged team is first');
        assert.deepEqual(await saved(), dragged, 'the order is saved on the server');

        // it is the same after a reload
        await load();
        assert.deepEqual(await order(), dragged, 'the order is kept across a reload');

        // Alt+Down on the grip moves the first team one place down, focus stays on its grip; Alt+Up puts it back
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row .team-grip').focus(), true`);
        await key('ArrowDown', true);
        const down = [dragged[1], dragged[0], ...dragged.slice(2)];
        await waitFor(`${JSON.stringify(down)}.join() === [...document.querySelectorAll('#live-sessions-list .desktop-team-row [data-on-click="desktop-team-open"]')].map(b => b.dataset.team).join()`, 'Alt+Down moved it one place down');
        assert.equal(await ev(`document.activeElement.classList.contains('team-grip') && document.activeElement.dataset.team`), dragged[0], 'the grip of the moved team keeps focus');
        await key('ArrowUp', true);
        await waitFor(`${JSON.stringify(dragged)}.join() === [...document.querySelectorAll('#live-sessions-list .desktop-team-row [data-on-click="desktop-team-open"]')].map(b => b.dataset.team).join()`, 'Alt+Up moved it back');
        await key('ArrowUp', true); // the first team cannot go higher: nothing changes
        await ev(framesJs(3));
        assert.deepEqual(await order(), dragged, 'the first team stays first on Alt+Up');

        // Move Down in the team menu (a keyboard or phone way, no grip)
        const menu = await ev(`(() => { const row = document.querySelector('#live-sessions-list .desktop-team-row'); row.querySelector('.sidebar-kebab-btn').click(); const items = [...row.querySelectorAll('.overflow-menu-item')].filter(i => i.dataset.onClick === 'group-move'); return items.map(i => i.textContent.replace(/\\s+/g, ' ').trim()); })()`);
        assert.deepEqual(menu, ['Move Up', 'Move Down'], 'the team menu has both moves ' + JSON.stringify(menu));
        await ev(`[...document.querySelectorAll('#live-sessions-list .desktop-team-row')[0].querySelectorAll('.overflow-menu-item')].find(i => i.dataset.onClick === 'group-move' && i.dataset.dir === 'down').click(), true`);
        await waitFor(`${JSON.stringify(down)}.join() === [...document.querySelectorAll('#live-sessions-list .desktop-team-row [data-on-click="desktop-team-open"]')].map(b => b.dataset.team).join()`, 'Move Down in the menu moved it');
        assert.deepEqual(await saved(), down, 'the menu move is saved too');
        await shot('team-order-after-1280');

        // a team on the saved list that is not drawn keeps its place: the order holds a team that is gone from the page
        await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_order: JSON.stringify(['ghost', ...${JSON.stringify(down)}]) }) }).then(r => r.ok)`);
        await load();
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row .team-grip').focus(), true`);
        await key('ArrowDown', true);
        await waitFor(`(${JSON.stringify([down[1], down[0], ...down.slice(2)])}).join() === [...document.querySelectorAll('#live-sessions-list .desktop-team-row [data-on-click="desktop-team-open"]')].map(b => b.dataset.team).join()`, 'a move with a hidden team on the list');
        assert.equal((await saved())[0], 'ghost', 'the hidden team keeps the top place on the list');
    } finally {
        await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_order: '[]' }) }).then(r => r.ok)`).catch(() => {});
        await client.close();
    }
    console.log('PASS Teams view order: drag by the grip, Alt+Up/Down, the menu, kept across a reload, a hidden team keeps its place (1280)');
})().catch(e => { console.error(e); process.exitCode = 1; });
