// Saved's toolbar as inbox mock v4 draws it (task #22754, UI/UX's MUSTs on task #22752): at 1280 the search (about 190 px, "Search saved items"), then All / Files / Messages, and nothing else but the
// Filters icon at the row's right edge (an intended difference, the Orchestrator's ruling on task #22754, as Needs you in task #22678): no Open | Done segment and no robot. Open / Done is the first field of the
// Filters panel ("Show"), then Type, Team, From, Saved since and Sort. At 390 the kind chips draw 28 px tall and keep a 44 px hit area, and the Filters icon shares their row: no Open/Done row, no robot.
// Walked at 1280 dark, 1280 light and 390 dark. GET /api/saved is stood in. Drives Chrome over CDP against the isolated dev server; CORAL_SCREENSHOT_DIR saves a shot of each toolbar.
const assert = require('node:assert');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');

const ITEMS = [
    { id: 1, kind: 'agent', ref: 'sid-a', key: '0123456789abcdef0123', title: 'Frontend Dev', snippet: 'About the importer', saved_at: '2026-10-20T10:00:00Z', team: 'team-a' },
    { id: 2, kind: 'board', ref: 'team-a', key: '1001', title: 'team-a board', snippet: 'Cold start numbers', saved_at: '2026-10-22T10:00:00Z', team: 'team-a' },
    { id: 3, kind: 'board', ref: 'team-b', key: '1002', title: 'team-b board', snippet: 'Migration plan', saved_at: '2026-10-23T10:00:00Z', done_at: '2026-10-24T10:00:00Z', team: 'team-b' },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const rows = () => ev(`[...document.querySelectorAll('#group-table-view .sl-row .ir-name')].filter(b => b.getClientRects().length).length`);
    const bar = () => ev(`(() => { const row = document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-search-row'); if (!row) return null; const rr = row.getBoundingClientRect(); const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
        const name = e => e.matches('.row-size-toggle') ? 'row-size' : e.matches('input') ? 'search' : (e.innerText || '').replace(/\\s+/g, ' ').replace([...e.querySelectorAll('.material-icons')].map(i => i.textContent).join(''), '').trim() || e.getAttribute('aria-label') || '';
        const list = [...row.querySelectorAll('input[type=search], button:not([data-row-choice]), select, .row-size-toggle')].filter(e => vis(e) && !e.closest('.list-bar-menu')).map(e => { const b = e.getBoundingClientRect(); return { name: name(e), aria: e.getAttribute('aria-label') || '', left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), h: Math.round(b.height * 10) / 10, w: Math.round(b.width) }; });
        const q = row.querySelector('input[type=search]');
        return { rowRight: Math.round(rr.right), list: list.sort((a, b) => Math.round((a.top + a.h / 2) / 12) - Math.round((b.top + b.h / 2) / 12) || a.left - b.left), placeholder: q?.getAttribute('placeholder') || '', qName: q?.getAttribute('aria-label') || '',
            openDone: [...document.querySelectorAll('#group-table-view .inbox-folder-toolbar .team-tb-pills, #group-table-view .inbox-folder-toolbar .team-tb-select')].some(vis),
            robot: [...document.querySelectorAll('#group-table-view .inbox-folder-toolbar .agent-copy')].some(vis), over: document.documentElement.scrollWidth - innerWidth }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile, theme] of [['1280-dark', 1280, 800, false, 'dark'], ['1280-light', 1280, 800, false, 'light'], ['390-dark', 390, 844, true, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`try { localStorage.removeItem('coral-saved-filters'); localStorage.removeItem('coral-inbox-saved-kind'); } catch {} true`);
            await ev(`(() => { const R = window.fetch, ITEMS = ${JSON.stringify(ITEMS)};
                window.fetch = (u, o) => { const url = new URL(String(u), location.href); if (url.pathname === '/api/team-artifacts') return Promise.resolve(Response.json({ artifacts: [], total: 0, has_more: false, versions: 'newest' }));
                    if (url.pathname !== '/api/saved') return R(u, o);
                    return Promise.resolve(Response.json({ items: ITEMS, open: ITEMS.filter(i => !i.done_at).length, done: ITEMS.filter(i => i.done_at).length })); }; return true; })()`);
            await setTheme(ev, theme);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('saved')).then(() => true)`);
            await waitFor(`[...document.querySelectorAll('#group-table-view .sl-row .ir-name')].filter(b => b.getClientRects().length).length === 2`, `${label}: the two open saved messages`, 15000);
            await waitFor(`!!document.querySelector('#group-table-view .saved-kind-switch')`, `${label}: the kind switch`, 8000);
            await ev(framesJs(4));
            const b = await bar();
            await shot(`saved-toolbar-${label}`);
            const names = b.list.map(c => c.name);
            assert.ok(!b.openDone, `${label}: no Open | Done segment on the bar (mock v4): ${JSON.stringify(names)}`);
            assert.ok(!b.robot, `${label}: no robot on the bar (as Needs you, task #22678): ${JSON.stringify(names)}`);
            const order = names.map(t => t === 'search' ? 'search' : /^All\b/.test(t) ? 'all' : /^Files\b/.test(t) ? 'files' : /^Messages\b/.test(t) ? 'messages' : /Filters/.test(t) || /Filters/.test(b.list.find(c => c.name === t)?.aria || '') ? 'filters' : t);
            const filters = b.list.find(c => /Filters/.test(c.aria) || /Filters/.test(c.name));
            assert.ok(filters, `${label}: the Filters icon stays (the Orchestrator's ruling on task #22754): ${JSON.stringify(b.list)}`);
            if (!mobile) {
                assert.deepEqual(order, ['search', 'all', 'files', 'messages', 'row-size', 'filters'], `${label}: search, All, Files, Messages, then Filters: ${JSON.stringify(names)}`);
                assert.equal(b.placeholder, 'Search saved items', `${label}: the search says "Search saved items" as the mock does`);
                const q = b.list.find(c => c.name === 'search');
                assert.ok(q.w >= 180 && q.w <= 200, `${label}: the search is about 190 px wide (mock), not the whole row: ${q.w}`);
                assert.ok(filters.left >= q.right - 1 && Math.abs(filters.top - q.top) <= 6 && filters.right <= b.rowRight + 2, `${label}: Filters follows the search on its row, left-aligned (task #23103): ${JSON.stringify([filters, b.rowRight])}`);
                assert.ok(new Set(b.list.map(c => c.top)).size === 1, `${label}: one row: ${JSON.stringify(b.list)}`);
            } else {
                assert.deepEqual(order, ['all', 'files', 'messages', 'filters'], `${label}: the chips and the Filters icon, nothing else: ${JSON.stringify(names)}`);
                const chips = b.list.filter(c => /^(All|Files|Messages)\b/.test(c.name));
                assert.ok(new Set(b.list.map(c => c.top + c.h / 2)).size <= 2 && Math.abs((chips[0].top + chips[0].h / 2) - (filters.top + filters.h / 2)) < 2, `${label}: the chips and Filters share one row: ${JSON.stringify(b.list)}`);
                for (const c of chips) assert.ok(Math.abs(c.h - 28) < 0.6, `${label}: ${c.name} draws 28 px tall as in the mock: ${JSON.stringify(c)}`);
                const hit = await ev(`[...document.querySelectorAll('#group-table-view .saved-kind-switch > button')].map(btn => { const r = btn.getBoundingClientRect(), x = r.left + r.width / 2, at = y => { const e = document.elementFromPoint(x, y); return !!e && (e === btn || btn.contains(e)); }; return at(r.top + r.height / 2 - 21) && at(r.top + r.height / 2 + 21); })`);
                assert.ok(hit.every(Boolean), `${label}: each chip keeps a 44 px hit area: ${JSON.stringify(hit)}`);
            }
            assert.ok(b.over <= 0, `${label}: no sideways scroll (${b.over} px)`);

            await ev(`document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-toggle').click(); true`); await ev(framesJs(3));
            const fields = await ev(`[...document.querySelectorAll('#group-table-view .inbox-folder-toolbar .list-bar-menu .list-bar-field')].filter(f => f.getClientRects().length).map(f => f.querySelector('.list-bar-field-label')?.textContent.trim() || '')`);
            assert.deepEqual(fields.slice(0, 5), ['Show', 'Type', 'Team', 'From', 'Saved since'], `${label}: the panel opens with Show, then Type, Team, From and Saved since: ${JSON.stringify(fields)}`);
            assert.ok(fields.includes('Sort'), `${label}: and Sort: ${JSON.stringify(fields)}`);
            assert.equal(await ev(`document.activeElement?.id || ''`), 'inbox-saved-show', `${label}: the panel opens with the focus on its first field, Show`);
            await shot(`saved-toolbar-panel-${label}`);
            const show = await ev(`(() => { const s = document.getElementById('inbox-saved-show'); return s ? { value: s.value, options: [...s.options].map(o => o.textContent.trim()) } : null; })()`);
            assert.deepEqual(show, { value: 'open', options: ['Open', 'Done'] }, `${label}: Show is Open, with Open and Done`);
            await ev(`(() => { const s = document.getElementById('inbox-saved-show'); s.value = 'done'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`[...document.querySelectorAll('#group-table-view .sl-row .ir-name')].filter(b => b.getClientRects().length).length === 1`, `${label}: Show Done lists the done message`, 8000);
            assert.equal(await ev(`document.getElementById('inbox-saved-show')?.value`), 'done', `${label}: Show keeps Done after the redraw`);
            await ev(`(() => { const s = document.getElementById('inbox-saved-show'); s.value = 'open'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`[...document.querySelectorAll('#group-table-view .sl-row .ir-name')].filter(b => b.getClientRects().length).length === 2`, `${label}: back to Open`, 8000);
            assert.equal(await rows(), 2, `${label}: Open lists the two open messages again`);
        }
    } finally { await client.close(); }
    console.log('Saved toolbar matches mock v4 at 1280 dark, 1280 light and 390 dark');
})().catch(e => { console.error(e); process.exit(1); });
