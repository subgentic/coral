// Task #26577: the Inbox Teams folder keeps the same order as the Agents list's Teams view (the saved `group_order`). At 1280 a team's row has a grip: drag it above the first team and the order is saved and
// kept across a reload; Alt+Up / Alt+Down on the grip moves it one place. At 390 (a phone, no grip a finger could miss) the row's menu has Move up and Move down. An archived team has neither. The setting is put
// back at the end. Isolated dev server; the history and the projects lists are stubbed in the page, the live agents are set in the page's state.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const W = require('./helpers/wait');

const TEAMS = [['harbor-web', 6, 4], ['lantern-app', 22, 2], ['billing-hub', 60, 3], ['meadow-ops', 120, 1], ['q2-promo-sprint', 7200, 0]]; // name, minutes ago, open goals
const AGENTS = { 'harbor-web': [['Orchestrator', 'work'], ['UI Designer', 'work'], ['API Builder', 'work'], ['QA Scout', 'wait'], ['Release Pilot', 'wait'], ['Docs Writer', 'idle']],
    'lantern-app': [['Orchestrator', 'work'], ['API Builder', 'work'], ['QA Scout', 'idle'], ['Backend Dev', 'idle']], 'billing-hub': [['Orchestrator', 'idle'], ['Reviewer', 'idle'], ['Backend Dev', 'idle']],
    'meadow-ops': [['Release Pilot', 'sleep'], ['Docs Writer', 'sleep']], 'q2-promo-sprint': [['Orchestrator', 'sleep']] };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const { settle } = W.bind(ev), coralReady = W.coralReady;
    const failures = [];
    const check = (name, ok, detail = '') => { if (ok) console.log(`  ok  ${name}`); else { failures.push(name); console.log(`  FAIL ${name} ${detail}`); } };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); await settle(250); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const stub = () => ev(`(() => { const R = window.fetch; const now = Date.now(), T = ${JSON.stringify(TEAMS)};
        const row = ([id, m]) => ({ session_id: 'board:' + id, type: 'group', title: id, board_label: id, source_type: 'board', message_count: 4, subscriber_count: 2, starred: id === 'harbor-web', updated_at: new Date(now - m * 60000).toISOString(), last_timestamp: new Date(now - m * 60000).toISOString() });
        const sessions = T.map(row);
        const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin);
            if (url.pathname === '/api/sessions/history/counts') return json({ all: 0, group: T.length, notes: 0, active: 0, starred: 1, archived: 0, by_agent_type: {}, tags: [] });
            if (url.pathname === '/api/sessions/history') { const g = url.searchParams.get('type') === 'group'; return json({ sessions: g ? sessions : [], total: g ? T.length : 0, page: 1, page_size: 50 }); }
            if (url.pathname === '/api/board/projects') return json(T.map(([p, , open]) => ({ project: p, board_id: p, board_label: p, subscriber_count: 2, message_count: 4, goals_brief: { open, seq: 1 }, ...(p === 'q2-promo-sprint' ? { archived: true, archived_at: '2026-11-17T10:00:00Z', goals_kept: 3 } : {}) })));
            return R(u, o); }; return true; })()`);
    const live = () => ev(`(() => { const A = ${JSON.stringify(AGENTS)}; const rows = [];
        for (const [team, list] of Object.entries(A)) list.forEach(([n, how], i) => rows.push({ session_id: team + '-' + i, name: n, display_name: n, agent_type: 'claude', server: 'local', board_project: team, board_subscriber_id: n, sleeping: how === 'sleep', archived: false, working: how === 'work', status: how === 'sleep' ? 'sleeping' : how === 'work' ? 'working' : 'idle', waiting_for_input: how === 'wait', waiting_kind: how === 'wait' ? 'permission' : null }));
        window.__qaState.liveSessions = rows; return true; })()`);
    const open = async (w, mobile, theme) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await stub(); await live();
        await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('chats-group')).then(() => true)`);
        await waitFor(`document.querySelectorAll('#group-table-view .ir-row').length === 5`, 'the five team rows', 15000);
        await waitFor(`/need you/.test(document.querySelector('#group-table-view .ir-row')?.textContent || '')`, 'the first team says it needs you', 8000).catch(() => {});
        await waitFor(`!!document.querySelector('#group-table-view .tl-section')`, 'the Archived teams heading (the projects list read)', 10000).catch(() => {});
    };
    const order = () => ev(`[...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row')].map(r => r.dataset.team)`);
    const saved = () => ev(`fetch('/api/settings').then(r => r.json()).then(j => JSON.parse(j.settings.group_order || '[]'))`);
    const put = v => ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_order: ${JSON.stringify(JSON.stringify(v))} }) }).then(r => r.ok)`);
    const mouse = (type, x, y) => client.Input.dispatchMouseEvent({ type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1 });
    const center = sel => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top }; })()`);
    const key = async (k, alt) => { const o = { key: k, code: k, windowsVirtualKeyCode: k === 'ArrowUp' ? 38 : 40, modifiers: alt ? 1 : 0 }; await client.Input.dispatchKeyEvent({ type: 'rawKeyDown', ...o }); await client.Input.dispatchKeyEvent({ type: 'keyUp', ...o }); };
    const rowSel = k => `#group-table-view [data-list="teams"] > .ir-row[data-team="${k}"]`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await open(1280, false, 'dark');
        await put([]); await open(1280, false, 'dark');
        const first = await order();
        check('1280: the four live teams are drawn, the archived one is in its own list', first.length === 4 && !first.includes('q2-promo-sprint'), JSON.stringify(first));
        check('1280: a live row has a grip, an archived one has none', await ev(`document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row .team-grip').length === 4 && !document.querySelector('#group-table-view [data-list="teams-archived"] .team-grip')`));
        const last = first[first.length - 1];
        await mouse('mouseMoved', 5, 5);
        await mouse('mouseMoved', ...Object.values(await center(rowSel(last))).slice(0, 2));
        const g0 = await center(`${rowSel(last)} .team-grip`), top = await center(rowSel(first[0]));
        check('1280: the grip is a 44 px high button over the row\'s left edge', await ev(`(() => { const g = document.querySelector(${JSON.stringify(rowSel(last) + ' .team-grip')}), r = g.getBoundingClientRect(); return g.tagName === 'BUTTON' && r.height >= 43.5 && r.width >= 18 && getComputedStyle(g).opacity === '1'; })()`));
        await mouse('mouseMoved', g0.x, g0.y); await mouse('mousePressed', g0.x, g0.y);
        for (let i = 1; i <= 8; i++) await mouse('mouseMoved', g0.x, g0.y + (top.top + 4 - g0.y) * i / 8);
        check('1280: the carried row is marked and a line shows where it lands', await ev(`document.querySelectorAll('.team-dragging').length === 1 && document.querySelectorAll('.team-drop-before').length === 1`));
        await shot('team-order-inbox-dragging-1280');
        await mouse('mouseReleased', g0.x, top.top + 4);
        const dragged = [last, ...first.slice(0, -1)];
        await waitFor(`${JSON.stringify(dragged)}.join() === [...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row')].map(r => r.dataset.team).join()`, 'the dragged team is first');
        check('1280: the drop is saved on the server', JSON.stringify(await saved()) === JSON.stringify(dragged), JSON.stringify(await saved()));
        await open(1280, false, 'dark');
        check('1280: the order is kept across a reload', JSON.stringify(await order()) === JSON.stringify(dragged), JSON.stringify(await order()));
        await ev(`document.querySelector(${JSON.stringify(rowSel(dragged[0]) + ' .team-grip')}).focus(), true`);
        await key('ArrowDown', true);
        const down = [dragged[1], dragged[0], ...dragged.slice(2)];
        await waitFor(`${JSON.stringify(down)}.join() === [...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row')].map(r => r.dataset.team).join()`, 'Alt+Down moved it one place down');
        check('1280: Alt+Down on the grip moved the team one place and saved it', JSON.stringify(await saved()) === JSON.stringify(down));
        await shot('team-order-inbox-after-1280');

        // a phone: no grip to miss, the row's menu moves the team
        await open(390, true, 'dark');
        const phone = await order();
        const menu = await ev(`(async () => { const row = document.querySelector(${JSON.stringify(rowSel(phone[1]))}); row.querySelector('.ir-more').click(); for (let i = 0; i < 60 && !document.querySelector('[role=menuitem]'); i++) await new Promise(r => requestAnimationFrame(r)); return [...document.querySelectorAll('[role=menuitem]')].filter(i => i.getClientRects().length).map(i => i.textContent.trim()); })()`);
        check('390: the row menu has Move up and Move down', menu.includes('Move up') && menu.includes('Move down'), JSON.stringify(menu));
        await shot('team-order-inbox-menu-390');
        await ev(`[...document.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === 'Move up').click(), true`);
        const up = [phone[1], phone[0], ...phone.slice(2)];
        await waitFor(`${JSON.stringify(up)}.join() === [...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row')].map(r => r.dataset.team).join()`, 'Move up moved it');
        check('390: Move up saved the order', JSON.stringify(await saved()) === JSON.stringify(up), JSON.stringify(await saved()));
    } finally {
        await put([]).catch(() => {});
        await client.close();
    }
    if (failures.length) { console.log(`FAIL ${failures.length} check(s)`); process.exitCode = 1; } else console.log('PASS Inbox Teams folder order: drag by the grip, Alt+Up/Down, the row menu on a phone, kept across a reload');
})().catch(e => { console.error(e); process.exitCode = 1; });
