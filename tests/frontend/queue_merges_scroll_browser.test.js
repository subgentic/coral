const { openMergeGroups } = require('./helpers/merges_groups');
// Task #24656 (Operator 2026-12-06: 'The Queue merge screen is jumping up when scrolling', and its sidebar row read the queue's name 'coral-go main'): a long Merges list,
// scrolled halfway with one change's details open, stays where it is through 2+ refreshes of the Queue tab (the resource queue's poll and clock), and its details stay open.
// The sidebar row reads 'Merges' before the list is read, after, and after the refreshes (no merge queue is listed by GET /api/merges/queues here: the Deploys section's one row, task #24835);
// the queue's own name is the page's title. 1280 and 390, light and dark.
// /api/merges answers from the page (150 changes in five releases); isolated runner server, no agent launched.
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const { BASE } = require('./test_base');
const shotFactory = require('./helpers/scene_shots'); // CORAL_SCREENSHOT_DIR: before and after frames of each width
const MOCK = `(() => { window.__queueTickMs = 1500; const old = window.fetch.bind(window); window.__mergeReads = 0;
    const versions = ['v2.1.31', 'v2.1.30', 'v2.1.29', 'v2.1.28', 'v2.1.27'];
    const rows = Array.from({ length: 150 }, (_, i) => { const v = versions[i % 5], next = v === 'v2.1.31'; return { task_id: 1000 + i, title: 'Approved change number ' + i, board: 'team-' + (i % 3), author: 'Builder', requested_by: { name: 'Builder', operator: false },
        reviewers: [{ name: 'Reviewer', verdict: 'approved', at: '2026-12-05T12:00:00Z' }], approved_at: '2026-12-05T12:00:00Z', approved_head: (String(i) + 'abcdef0123456789').repeat(4).slice(0, 40),
        landed: { state: next ? 'no' : 'yes', error: '' }, release: { state: next ? 'next' : 'released', version: v } }; });
    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; if (p !== '/api/merges') return old(u, o); window.__mergeReads++;
        const body = { queue: { id: 1, name: 'coral-go main', repository: { name: 'coral', branch: 'main', available: true, reason: '' } }, queues: [{ id: 1, name: 'coral-go main' }], next_version: 'v2.1.31',
            releases: versions.map((v, i) => ({ state: i ? 'released' : 'next', version: v, count: 30 })), rows, capped: false };
        return new Promise(r => setTimeout(() => r(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })), window.__mergeDelay || 0)); };
    window.__mergesScroller = n => { for (; n; n = n.parentElement) { if (/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight) return n; } return document.scrollingElement; }; })();`;
const label = `[...document.querySelectorAll('[data-key^="deploy:"] .view-list-name')].filter(n => n.getClientRects().length).map(n => n.firstChild?.textContent || '')`;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'queue-merges-scroll');
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: MOCK });
        for (const [width, theme] of [[1280, 'light'], [390, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 760, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=merges' }); await Page.loadEventFired(); await coralReady(ev); await setTheme(ev, theme);
            await ev(`window.__mergeDelay = 0; true`);
            await openMergeGroups(ev, waitFor);
            await waitFor(`/Approved change number 149/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'the long Merges list', 15000);
            // before load: a second read that is slow (the Refresh button), the row is Merges while it is out
            await ev(`window.__mergeDelay = 1500; [...document.querySelectorAll('.queue-merges button')].find(b => b.textContent === 'Refresh').click(); true`);
            await waitFor(`/Reading/.test(document.querySelector('.queue-merges')?.textContent || '')`, 'the read out', 5000);
            const during = await ev(label);
            await waitFor(`/Approved change number 149/.test(document.querySelector('.queue-merges')?.textContent || '')`, 'the list read again', 8000);
            const after = await ev(label);
            check(during.length > 0 && during.every(t => t === 'Merges'), `${width} ${theme}: the sidebar row reads Merges while the list is read`, during);
            check(after.length > 0 && after.every(t => t === 'Merges'), `${width} ${theme}: the sidebar row reads Merges once the list is read`, after);
            check(/coral-go main/.test(await ev(`document.querySelector('.queue-tab-title')?.textContent || ''`)), `${width} ${theme}: the queue's name is the page's title`);
            // halfway down, one change's details open
            const opened = await ev(`(() => { const box = window.__mergesScroller(document.getElementById('queue-tab-body')); const half = Math.round((box.scrollHeight - box.clientHeight) / 2); box.scrollTop = half;
                const btn = [...document.querySelectorAll('.queue-merges .dt-primary, .queue-merges .dt-mail-open')].find(b => b.getBoundingClientRect().top > 120 && b.getBoundingClientRect().top < innerHeight - 200); btn.click(); box.scrollTop = half;
                return { top: box.scrollTop, max: box.scrollHeight - box.clientHeight, text: btn.textContent.trim().slice(0, 40) }; })()`);
            await waitFor(`!!document.querySelector('.queue-merges .dt-detail:not([hidden]) .queue-merge-detail')`, 'the change details', 3000);
            const before = await ev(`(() => { const box = window.__mergesScroller(document.getElementById('queue-tab-body')); return { top: box.scrollTop, reads: window.__mergeReads, tag: (window.__mergesPanel = document.querySelector('.queue-merges'), 1) }; })()`);
            await shot(`${width}-${theme}-1-scrolled-details-open`);
            await new Promise(r => setTimeout(r, 4500)); // sleep-ok: three of the Queue tab's 1.5 s clock refreshes (and a 5 s poll) go by untouched
            const later = await ev(`(() => { const box = window.__mergesScroller(document.getElementById('queue-tab-body')); return { top: box.scrollTop, open: document.querySelectorAll('.queue-merges .dt-detail:not([hidden]) .queue-merge-detail').length, same: window.__mergesPanel === document.querySelector('.queue-merges') }; })()`);
            const labels = await ev(label);
            await shot(`${width}-${theme}-2-after-refreshes`);
            console.log(`[INFO] ${width} ${theme}: opened ${JSON.stringify(opened)}, before ${JSON.stringify(before)}, after refreshes ${JSON.stringify(later)}`);
            check(opened.max > 600, `${width} ${theme}: the list is long enough to scroll`, opened);
            check(Math.abs(later.top - before.top) <= 2, `${width} ${theme}: the scroll position is unchanged after 2+ refreshes`, { before: before.top, after: later.top });
            check(later.open === 1, `${width} ${theme}: the open details stay open after 2+ refreshes`, later);
            check(labels.length > 0 && labels.every(t => t === 'Merges'), `${width} ${theme}: the sidebar row reads Merges after the refreshes`, labels);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${width} ${theme}: no sideways overflow`);
        }
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
