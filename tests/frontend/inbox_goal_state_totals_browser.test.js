const { POPULATED_CHAT_COUNTS } = require('./helpers/populated_chat_counts');
// The Inbox Goals State menu counts every goal, not the one page that was read (#22180). The server answers 100 goals a page, oldest first, and the folder read only the first: a team with many finished goals
// showed "All 100, Active 2, Done 91" while it had more active ones. Now the open goals are read to the last page (here 3 a page, so 3 pages), the menu's numbers are the server's true totals (state_counts), and Active lists
// every active goal. The goals are stood in at GET /api/goals. Drives Chrome over CDP against the isolated dev server.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const ACTIVE = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, board_id: 'team-a', title: `Active goal ${i + 1}`, outcome: 'x', state: 'active', driver: 'Orchestrator', updated_at: `2026-10-${10 + i}T10:00:00Z`, rollup: { done: 0, active: 1, blocked: 0, queued: 0 } }));
const OTHER = [
    { id: 20, board_id: 'team-a', title: 'Proposed goal', outcome: 'x', state: 'proposed', driver: 'Orchestrator', updated_at: '2026-10-21T10:00:00Z', rollup: { done: 0, active: 0, blocked: 0, queued: 1 } },
    { id: 21, board_id: 'team-a', title: 'Finished goal', outcome: 'x', state: 'done', driver: 'Orchestrator', updated_at: '2026-10-01T10:00:00Z', rollup: { done: 3, active: 0, blocked: 0, queued: 0 } },
];
const TOTALS = { proposed: 1, active: 7, blocked: 0, done: 91, dropped: 4 }; // the server's counts: far more than the page held

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const titles = () => ev(`[...document.querySelectorAll('.goal-decision-title')].filter(b => b.getClientRects().length).map(b => b.textContent.replace(/^#\\d+\\s+/, '').trim())`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady('startup', 'liveList', 'settings'); await ev(POPULATED_CHAT_COUNTS);
        await ev(`try { localStorage.removeItem('coral-inbox-goals-filters'); } catch {} true`);
        await ev(`(() => { const R = window.fetch, A = ${JSON.stringify(ACTIVE)}, O = ${JSON.stringify(OTHER)}, T = ${JSON.stringify(TOTALS)}; window.__goalReads = [];
            window.fetch = (u, o) => { if (!/\\/api\\/goals(\\?|$)/.test(String(u))) return R(u, o); const q = new URL(String(u), location.href).searchParams, state = q.get('state'), limit = Number(q.get('limit') || 100), cursor = Number(q.get('cursor') || 0); window.__goalReads.push(String(u));
                const pool = (state ? O.concat(A).filter(g => state.split(',').includes(g.state)) : A.concat(O.filter(g => g.state === 'proposed'))).sort((a, b) => a.id - b.id);
                const size = limit === 1 ? 1 : 3, rows = pool.slice(cursor, cursor + size), next = cursor + size < pool.length ? String(cursor + size) : '';
                return Promise.resolve(new Response(JSON.stringify({ goals: rows, next_cursor: next, ...(cursor ? {} : { state_counts: T }) }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; return true; })()`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await waitFor(`document.querySelectorAll('.view-list-item').length > 3`, 'the folders', 10000);
        await ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`);
        await waitFor(`document.querySelectorAll('.goal-decision-title').length >= 1 && !!document.querySelector('.inbox-folder-toolbar .gc-states.filter-menu')`, 'the goals', 10000); await settle(500);
        const t = await titles();
        check('Active lists every active goal, not the first page of them, then the backlog goal', t.length === 8 && t.slice(0, 7).every(x => /^Active goal/.test(x)) && t[7] === 'Proposed goal', JSON.stringify(t));
        await ev(`document.querySelector('.gc-states.filter-menu>button').click(); true`);
        await waitFor(`document.querySelector('.gc-states.filter-menu [role=menu]:not([hidden])')`, 'the State menu opens');
        await waitFor(`[...document.querySelectorAll('.gc-states.filter-menu .menu-item-count')].every(n => /^\\d+$/.test(n.textContent))`, 'the counts arrive', 10000);
        const counts = await ev(`[...document.querySelectorAll('.gc-states.filter-menu [role=menuitemcheckbox]')].map(b => (b.getAttribute('aria-label') || b.textContent).replace(/\\s+/g, ' ').trim()).join('|')`);
        if (process.env.CORAL_SCREENSHOT_DIR) { const fs = require('fs'); fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(require('path').join(process.env.CORAL_SCREENSHOT_DIR, 'goal-state-menu-1280.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        check('the menu shows the true total of each state', counts === 'All 103|Active 7|Blocked 0|Backlog 1|Done 91|Dropped 4', counts);
        await ev(`document.querySelector('.gc-states.filter-menu>button').click(); true`);
        check('the open goals were read page after page, one request at a time', (await ev(`window.__goalReads.filter(u => !/state=/.test(u) && /limit=100/.test(u)).length`)) >= 3, JSON.stringify(await ev(`window.__goalReads`)));
    } finally { await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} goal state totals checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
