// Task #26696, the walk's finding 2 (task #26679): Inbox All chats and Active now went back to the top during live updates (scrollTop 155 to 0). A long list of chats is scrolled
// into the middle, then the live updates come: the counts move (a new chat, read again), a plain redraw, and the 4 s re-read while the history is still being indexed. The row
// being read must not move. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const N = 40;
const row = (i, active) => ({ session_id: 'sess-' + i, source_type: 'claude', agent_name: 'Dev ' + i, display_name: 'Dev ' + i, summary: 'Chat number ' + i, last_timestamp: new Date(Date.UTC(2026, 10, 25, 10, 0) - i * 60000).toISOString(), duration_sec: 600, starred: false, archived: false, active, tags: [] });
const COUNTS = { all: N, group: 0, notes: 0, starred: 0, active: N, archived: 0, by_agent_type: { claude: N }, tags: [] };
const ROWS = `document.querySelectorAll('#group-table-view tr[data-key], #group-table-view .ir-row[data-row-key]')`;
const SCROLLER = `(() => { for (let e = ${ROWS}[0]; e; e = e.parentElement) { const o = getComputedStyle(e).overflowY; if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 1) return e; } return document.scrollingElement; })()`;
// the row being read: the one at the top of the view, by its chat's words
const READING = `(() => { const s = ${SCROLLER}, top = s === document.scrollingElement ? 0 : s.getBoundingClientRect().top; return [...${ROWS}].find(r => r.getBoundingClientRect().top >= top - 2); })()`; /* rows are 72 px: 2 px of slack keeps the row being read the same row when scrollTop (whole pixels) drifts a fractional row height, e.g. 72.375 */

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 800, true]]) {
            for (const [key, title, gap] of [['chats', 'All chats', 0], ['chats-active', 'Active now', 80]]) {
                const at = `${w} px ${title}: `;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await coralReady('startup', 'liveList', 'settings');
                await ev(`(() => { const R = window.fetch, row = ${row.toString()}; window.__n = ${N}; window.__indexing = false;
                    window.fetch = (u, o) => { const url = new URL(String(u), location.href), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                        const rows = Array.from({ length: window.__n }, (_, i) => row(window.__n - ${N} - i + 1000, true)).map((r, i) => Object.assign(r, { last_timestamp: new Date(Date.UTC(2026, 10, 25, 10, 0) - i * 60000).toISOString() }));
                        if (url.pathname === '/api/sessions/history/counts') return json(Object.assign({}, ${JSON.stringify(COUNTS)}, { all: window.__n, active: window.__n, by_agent_type: { claude: window.__n } }));
                        if (url.pathname === '/api/sessions/history') return json({ sessions: rows, total: rows.length, page: 1, page_size: 50, indexing: window.__indexing });
                        return R(u, o); }; return true; })()`);
                await ev(`window.switchNavTab('hub-inbox'); true`);
                await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('${key}')).then(() => true)`);
                await waitFor(`${ROWS}.length >= ${N}`, at + `${N} chats`, 10000); await settle(300);
                await ev(`(() => { const s = ${SCROLLER}; s.scrollTop = 155; return true; })()`); await settle(200);
                // Active now: the list's first row sits 80 px below the view's top, so a chat that comes in above it is itself in view (a wider or taller header does this on another machine, task #26924)
                if (gap && !mobile) { await ev(`(() => { const s = ${SCROLLER}, top = s === document.scrollingElement ? 0 : s.getBoundingClientRect().top; s.scrollTop += ${ROWS}[0].getBoundingClientRect().top - top - ${gap}; return true; })()`); await settle(200); }
                const place = async (key) => ev(`(() => { const s = ${SCROLLER}, k = ${JSON.stringify(key || '')}, r = k ? [...${ROWS}].find(x => (x.dataset.key || x.dataset.rowKey) === k) : ${READING}; return { top: Math.round(s.scrollTop), row: r ? (r.dataset.key || r.dataset.rowKey || '') : '', y: r ? r.getBoundingClientRect().top : null }; })()`);
                const start = await place();
                assert.ok(start.top > 50, at + 'the list scrolled into the middle ' + JSON.stringify(start));
                const steps = [
                    ['a plain redraw', `g.refreshGroupTable('hub-inbox')`],
                    ['the counts are read and say the same', `m.loadChatCounts(() => g.refreshGroupTable('hub-inbox'))`],
                    ['a new chat comes in at the top', `(window.__n += 1, m.loadChatCounts(() => g.refreshGroupTable('hub-inbox')))`],
                    ['the history is still being indexed: read again 4 s later', `(window.__indexing = true, window.__n += 1, m.loadChatCounts(() => g.refreshGroupTable('hub-inbox')))`],
                ];
                for (const [what, js] of steps) {
                    const before = await place();
                    await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'mailbox_chats.js'), g = await import((window.__coralStatic || '/static/') + 'sidebar_groups.js'); await ${js}; return true; })()`);
                    await settle(what.includes('4 s') ? 5200 : 600);
                    await ev(`window.__indexing = false; true`);
                    
                    const after = await place(before.row), moved = after.row === before.row ? Math.round((after.y - before.y) * 10) / 10 : null;
                    console.log(`MEASURE ${at}${what}: scrollTop ${before.top} -> ${after.top}, the row being read ${before.row} -> ${after.row}, moved ${moved === null ? 'off' : moved + ' px'}`);
                    if (!(after.top > 0 && after.row === before.row && Math.abs(moved) < 1)) /* under a pixel: scrollTop is whole pixels, a row's top is not */ failures.push(`${at}${what}: the row being read moved (${JSON.stringify(before)} -> ${JSON.stringify(after)})`);
                }
            }
        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('PASS Inbox All chats and Active now keep the row being read in place through live updates at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
