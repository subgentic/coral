// task #24638 (the Operator, 12-06, on review24534.html): on an All chats row the time is the last thing on the right, on every screen: 1280, 768 and 390, Normal and Compact, light and dark, at rest and with the
// pointer on the row (the hover actions). Nothing (agent, team, chips, the star and archive buttons) may sit to its right.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { swapTheme } = require('./helpers/theme');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const S = `(window.__coralStatic || '/static/')`;
    const stub = () => ev(`(async () => { const R = window.fetch; const now = Date.now();
        const row = (id, title, i, x = {}) => ({ session_id: id, type: 'agent', title, summary: 'm', agent_name: 'Orchestrator', display_name: 'Orchestrator', board_name: 'coral-hub', last_timestamp: new Date(now - i * 3600000).toISOString(), duration_sec: 600, source_type: 'claude', ...x });
        const sessions = [row('c-1', 'Why is the Inbox slow to open?', 0, { active: true, current_task: { id: 24621, title: 'All chats Normal: current task line', status: 'in_progress', goal_id: 377, goal_title: 'Rows that read the same everywhere' } }),
            row('c-2', 'Fix the flaky test in the board', 2, { starred: true }), row('c-3', 'Plan the release', 26, { board_name: '', agent_name: 'Backend Dev', display_name: 'Backend Dev' }), row('c-4', 'An archived chat with a rather long title that has to be cut short somewhere before the time', 50, { archived: true })];
        const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin);
            if (url.pathname === '/api/sessions/history/counts') return json({ all: 4, group: 0, notes: 0, active: 1, starred: 1, archived: 1, by_agent_type: { claude: 4 }, tags: [] });
            if (url.pathname === '/api/sessions/history') return json({ sessions, total: 4, page: 1, page_size: 50 });
            return R(u, o); }; return true; })()`);
    // For each row: the right edge of the time, and of every other thing drawn in the row (text, buttons, icons, chips), the actions included even when they wait for the hover.
    const measure = () => ev(`[...document.querySelectorAll('#group-table-view .dt-table tbody tr:not(.dt-group)')].map(r => {
        const vis = e => { const cs = getComputedStyle(e); return cs.display !== 'none' && cs.visibility !== 'hidden' || e.matches('.dt-flag, .ir-native-actions *'); };
        const time = r.querySelector('.ir-native-time') || r.querySelector('.dt-mail-time') || r.querySelector('td[data-key="when"]');
        const inTime = n => !!time && time.contains(n);
        const rects = []; const w = document.createTreeWalker(r, NodeFilter.SHOW_ALL);
        for (let n = w.currentNode; n; n = w.nextNode()) {
            if (n.nodeType === 3) { if (!n.textContent.trim() || inTime(n)) continue; const p = n.parentElement; if (!p || !vis(p) || p.getBoundingClientRect().width <= 1 || p.closest('.dt-sr, .sr-only, .visually-hidden')) continue; const g = document.createRange(); g.selectNodeContents(n); for (const b of g.getClientRects()) if (b.width > 0) rects.push({ what: 'text:' + n.textContent.trim().slice(0, 20), right: b.right }); }
            else if (n.nodeType === 1 && n.matches('button:not(.dt-primary):not(.dt-mail-open), svg, img, .material-icons, .dt-team-dot') && !inTime(n) && vis(n)) { const b = n.getBoundingClientRect(); if (b.width > 0 && b.height > 0) rects.push({ what: n.tagName + '.' + String(n.className && n.className.baseVal !== undefined ? n.className.baseVal : n.className).slice(0, 24), right: b.right }); }
        }
        const tb = time ? [...time.querySelectorAll('*')].concat([time]) : [], tr = time ? (() => { const g = document.createRange(); g.selectNodeContents(time); const rs = [...g.getClientRects()].filter(b => b.width > 0); return rs.length ? Math.max(...rs.map(b => b.right)) : null; })() : null;
        const row = r.getBoundingClientRect(), worst = rects.sort((a, b) => b.right - a.right)[0] || null;
        return { text: r.textContent.replace(/\\s+/g, ' ').slice(0, 50), timeText: time ? time.textContent.trim() : null, timeRight: tr, rowRight: Math.round(row.right), worst, hasTime: !!time && tr != null };
    })`);
    const failures = [];
    try {
        await Page.enable();
        for (const [w, h, mobile, size] of [[1280, 800, false, 'normal'], [1280, 800, false, 'compact'], [768, 900, false, 'normal'], [768, 900, false, 'compact'], [390, 844, true, 'normal'], [390, 844, true, 'compact']]) {
            const at = `${w} px ${size}: `;
            try {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
                const pre = await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await ev(size === 'compact' ? `localStorage.setItem('coral-row-size', 'compact'); true` : `localStorage.removeItem('coral-row-size'); true`);
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await stub();
                await ev(`window.switchNavTab('hub-inbox'); true`);
                await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('chats')).then(() => true)`);
                await waitFor(`document.querySelectorAll('#group-table-view .dt-table tbody tr:not(.dt-group)').length === 4`, at + 'the four chats', 15000);
                await ev(framesJs(3));
                for (const theme of ['dark', 'light']) {
                    await swapTheme(ev, theme); await ev(framesJs(3));
                    if (process.env.CORAL_SCREENSHOT_DIR) { const fs = require('node:fs'), d = process.env.CORAL_SCREENSHOT_DIR; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/time-${w}-${size}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                    for (const hover of mobile ? [false] : [false, true]) {
                        if (hover) { const p = await ev(`(() => { const r = document.querySelector('#group-table-view .dt-table tbody tr:not(.dt-group)').getBoundingClientRect(); return { x: Math.round(r.left + 200), y: Math.round(r.top + r.height / 2) }; })()`); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(3)); }
                        const rows = await measure(), ctx = at + theme + (hover ? ' hover' : '') + ': ' + JSON.stringify(rows);
                        assert.equal(rows.length, 4, ctx);
                        assert.ok(rows.every(r => r.hasTime && r.timeText.length > 0), 'every row has its time: ' + ctx);
                        assert.ok(rows.every(r => !r.worst || r.worst.right <= r.timeRight + 1), 'nothing is drawn to the right of the time: ' + ctx);
                    }
                }
                await Page.removeScriptToEvaluateOnNewDocument({ identifier: pre.identifier });
            } catch (e) { failures.push(at + e.message.split('\n')[0]); }
        }
        assert.deepEqual(failures, []);
        console.log('\nAll chat time-last checks passed');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
