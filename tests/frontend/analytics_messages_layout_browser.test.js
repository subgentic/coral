// Task #24666 (Operator 2026-12-06: 'These graphs can both go the width of the screen, then the tables can as well. But make them paginated and scrollable.'): on Analytics > Team communication
// at 1280 the cards Who talks to whom, Messages over time, Sent and received by agent and Across teams are each the page's width, stacked in that order. Every table (and the grid's senders)
// shows at most 10 rows with a pager (‹ 1–10 of T ›) that turns the page; the grid keeps the sender's name in view while it scrolls sideways. At 390 one column, the tables paged the same.
// /api/analytics/activity answers from the page (23 agents, 14 team pairs, 25 task rows). Isolated runner server, no agent launched.
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const shotFactory = require('./helpers/scene_shots'); // CORAL_SCREENSHOT_DIR: frames at each width and theme
const TEAM = 'coral-go-team';
const AGENTS = Array.from({ length: 23 }, (_, i) => i === 0 ? 'Orchestrator' : `Agent ${String.fromCharCode(64 + i)} Dev`);
const today = new Date().toISOString().slice(0, 10);
const day = back => new Date(Date.parse(today + 'T00:00:00Z') - back * 86400000).toISOString().slice(0, 10);
const TEAMS = ['coral-hub', 'windows', 'docs', 'design', 'beta', 'site', 'ops'];
const ACTIVITY = { project: TEAM, days: Array.from({ length: 14 }, (_, i) => ({ day: day(13 - i), posts: 20 + i, cross: i % 3, automated: 9, operator: i % 4, tasks_done: i % 2 })), tasks_done: 7, agent_posts: 900, automated_posts: 126, cross_posts: 40, operator_posts: 21, assigned: 9,
    agents: AGENTS.map((a, i) => ({ name: a, sent: 200 - i * 7, received: 150 - i * 5, to_operator: i % 3, asks_operator: i % 2 })),
    edges: AGENTS.flatMap((a, i) => AGENTS.filter((_, j) => j !== i && (i + j) % 3 === 0).map(b => ({ from: a, to: b, count: (i * 7) % 11 + 1 }))).sort((x, y) => y.count - x.count),
    pairs: TEAMS.flatMap((t, i) => [{ from: TEAM, to: t, messages: 20 - i, requests: i % 3, accepted: i % 2 }, { from: t, to: TEAM, messages: 10 + i, requests: 1, accepted: 1 }]),
    task_messages: Array.from({ length: 25 }, (_, i) => ({ task_id: 24000 + i, agent: AGENTS[i % 23], sent: 10 + i, received: 5 + i, within: 8, across: i % 4 })),
    asks: { asked: 12, answered: 11, median_s: 250, slowest_s: 900 } };
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data !== undefined ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'analytics-messages');
    const card = title => `[...document.querySelectorAll('#cost-comm .atab-card')].find(c => c.querySelector('.atab-h')?.textContent.trim().startsWith(${JSON.stringify(title)}))`;
    const rowsOf = title => ev(`(() => { const c = ${card(title)}; if (!c) return -1; return c.querySelectorAll(${JSON.stringify(title === 'Who talks to whom' ? '.atab-mx-r' : 'tbody tr.dt-row')}).length; })()`);
    const pagerOf = title => ev(`(() => { const c = ${card(title)}; const p = c && c.querySelector('.atab-pager'); return p ? { say: p.querySelector('[role="status"]').textContent, prev: !!p.querySelector('button[aria-label^="Previous page"]:disabled'), next: !!p.querySelector('button[aria-label^="Next page"]') } : null; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { const R = window.fetch.bind(window); window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin), p = url.pathname;
                const ok = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (p === '/api/analytics/activity') return ok({ range: url.searchParams.get('range'), activity: ${JSON.stringify(ACTIVITY)} });
                if (p === '/api/board/projects') return ok([{ board_id: '${TEAM}', board_label: '${TEAM}' }]);
                return R(u, o); }; return true; })()`);
        await ev(`localStorage.setItem('coral-analytics-period', JSON.stringify({ key: 'fortnight' })); window.switchNavTab('tokens'); true`);
        await waitFor(`document.querySelectorAll('#cost-nav-list .row-btn').length >= 4`, 'the list of views', 10000);
        await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'analytics_views.js'); m.selectView('comm'); return true; })()`);
        await waitFor(`document.querySelectorAll('#cost-comm .atab-kpi').length >= 6 && !!(${card('Across teams')})`, 'Team communication drawn', 15000);
        for (const [w, theme] of [[1280, 'light'], [1280, 'dark'], [390, 'light'], [390, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile: w < 600 }); await Emulation.setTouchEmulationEnabled({ enabled: w < 600 });
            await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`);
            await waitFor(`window.innerWidth === ${w}`, `the window at ${w}`, 8000);
            await ev(`(async () => { const row = [...document.querySelectorAll('#cost-nav-list .row-btn, .view-list [data-key="comm"]')].find(b => b.getClientRects().length && /Team communication/.test(b.textContent)); if (row) row.click(); else { const m = await import((window.__coralStatic || '/static/') + 'analytics_views.js'); m.selectView('comm'); } return true; })()`); // a phone shows the list of views until one is picked
            await waitFor(`!!(${card('Across teams')}) && (${card('Across teams')}).getClientRects().length > 0`, `the tab on screen at ${w}`, 8000);
            await new Promise(r => setTimeout(r, 400)); // sleep-ok: the tab's resize redraw settles
            const at = `${w} ${theme}`;
            const boxes = await ev(`(() => { const host = document.getElementById('cost-comm'); return ['Who talks to whom', 'Messages over time', 'Sent and received by agent', 'Across teams'].map(t => { const c = [...host.querySelectorAll('.atab-card')].find(x => x.querySelector('.atab-h')?.textContent.trim().startsWith(t)); const r = c ? c.getBoundingClientRect() : null, pw = c ? c.parentElement.getBoundingClientRect() : null; return r && { t, top: Math.round(r.top + scrollY), left: Math.round(r.left - pw.left), share: +(r.width / pw.width).toFixed(2), parent: c.parentElement.id || c.parentElement.className }; }); })()`);
            check(boxes.every(b => b && b.share >= 0.97 && b.left <= 2), `${at}: each of the four cards is the tab's full width`, boxes);
            check(boxes.every((b, i) => !i || (b && boxes[i - 1] && b.top > boxes[i - 1].top)), `${at}: stacked in order: Who talks to whom, Messages over time, Sent and received, Across teams`, boxes.map(b => b && b.top));
            for (const t of ['Sent and received by agent', 'Across teams', 'Messages per agent and task', ...(w >= 600 ? ['Who talks to whom'] : [])]) {
                const n = await rowsOf(t), p = await pagerOf(t);
                check(n > 0 && n <= 10, `${at}: ${t} shows at most a page of 10 rows`, { rows: n });
                check(!!p && /^1–10 of \d+$/.test(p.say) && p.prev && p.next, `${at}: ${t} has a pager on its first page`, p);
            }
            if (w === 1280) {
                const sticky = await ev(`getComputedStyle(document.querySelector('#cost-comm .atab-mx-r')).position`);
                check(sticky === 'sticky', `${at}: the sender's name stays in view while the grid scrolls sideways`, sticky);
                const cols = await ev(`document.querySelectorAll('#cost-comm .atab-mx-h').length`);
                check(cols > 10, `${at}: the grid has a column for every agent, more than the 10 it had`, cols);
            }
            await shot(`${w}-${theme}`);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${at}: no page overflow`);
        }
        // turning the page: Next shows 11-20 and other rows; Previous comes back
        const t = 'Sent and received by agent';
        const first = await ev(`${card(t)}.querySelector('tbody').textContent`);
        await ev(`${card(t)}.querySelector('.atab-pager button[aria-label^="Next page"]').click(); true`);
        const second = await pagerOf(t), text2 = await ev(`${card(t)}.querySelector('tbody').textContent`);
        check(second && /^11–20 of 23$/.test(second.say) && text2 !== first, 'Next page shows rows 11-20 of 23', second);
        const act = await ev(`document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName || ''`);
        check(act.startsWith('Next page'), 'the keyboard stays on Next page', act);
        await ev(`${card(t)}.querySelector('.atab-pager button[aria-label^="Next page"]').click(); true`);
        check(/^21–23 of 23$/.test((await pagerOf(t)).say) && await rowsOf(t) === 3, 'the last page shows rows 21-23');
        await ev(`${card(t)}.querySelector('.atab-pager button[aria-label^="Previous page"]').click(); ${card(t)}.querySelector('.atab-pager button[aria-label^="Previous page"]').click(); true`);
        check(/^1–10 of 23$/.test((await pagerOf(t)).say) && await ev(`${card(t)}.querySelector('tbody').textContent`) === first, 'Previous page comes back to the first rows');
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
