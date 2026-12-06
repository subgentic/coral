// Task #24605 (goal #376: "no more than 1 API request every few seconds while idle"): the Analytics page, left open and untouched, makes at most 10 API requests per 30 s
// (the shell around it included: the agent list, the Inbox badge, health and the rest). FD6's smoke on main 337ee4362f (task #24599) counted ~59.
// A hidden tab makes none of its own Analytics requests. Each request is listed by endpoint with the script that started it, so a new poll shows who added it.
// Fresh data still comes: when the summary's totals move, the whole page is read again (here at once, the tab coming back into view).
// Isolated runner server, no agent launched. The window starts 45 s after the page opens, past its first load and the shell's start-up checks (auto-wake looks 6 times
// in its first 36 s), as FD6's measure starts at 60 s.
// cdp-timeout: 360 (45 s settle, 60 s idle, 30 s hidden, 110 s busy: about 4.5 minutes)
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');
// Counted over 60 s, as FD6's measure is: the shell's minute polls (auth, sign-in line, hooks) start together at load, so one 30 s window has all of them and the next none.
const WINDOW_MS = Number(process.env.IDLE_WINDOW_MS || 60000), LIMIT = Number(process.env.IDLE_LIMIT || 20), SETTLE_MS = Number(process.env.IDLE_SETTLE_MS || 45000), BUSY_MS = 110000;
// A switch in the page: once window.__bumpUsage is set, every summary answer counts one more request, as a working agent's next turn would. With window.__bumpEach
// every answer counts one more than the last: totals that never stop moving, as on a busy Coral or a rolling range losing its oldest hour.
const BUMP = `(() => { const real = window.fetch.bind(window); window.fetch = async (u, o) => { const r = await real(u, o); if (!window.__bumpUsage || !/\\/api\\/token-usage\\/summary/.test(String(u && u.url || u))) return r;
    if (window.__bumpEach) window.__bumpUsage++; const d = await r.clone().json().catch(() => null); if (!d) return r; d.totals = { ...(d.totals || {}), num_requests: (d.totals?.num_requests || 0) + window.__bumpUsage };
    return new Response(JSON.stringify(d), { status: r.status, headers: { 'Content-Type': 'application/json' } }); }; })();`;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const { Network } = client;
    const failures = [], check = (ok, label, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(label); };
    const origin = new URL(BASE).origin;
    let log = null;
    // Every request to the server that is not a static file: fetch, XHR, EventSource and the rest; the script and line that started it.
    Network.requestWillBeSent(e => {
        if (!log) return;
        const u = new URL(e.request.url, origin);
        if (u.origin !== origin || u.pathname.startsWith('/static/') || e.type === 'Document' || e.type === 'Image' || e.type === 'Stylesheet' || e.type === 'Script' || e.type === 'Font') return;
        const frames = (e.initiator && e.initiator.stack && e.initiator.stack.callFrames) || [];
        const own = frames.filter(f => /\/static\//.test(f.url) && !/\/(api|fetch_util|net)\.js/.test(f.url)).slice(0, 2).map(f => `${f.url.replace(/^.*\/static\/(v[^/]+\/)?/, '')}:${f.lineNumber + 1} ${f.functionName || '(anon)'}`);
        log.push({ t: Date.now(), path: u.pathname, type: e.type, by: own.join(' < ') || frames.slice(0, 1).map(f => `${f.url.replace(/^.*\//, '')}:${f.lineNumber + 1}`).join('') || e.initiator?.type });
    });
    const summary = list => { const m = new Map(); for (const r of list) { const k = `${r.path} [${r.by}]`; m.set(k, (m.get(k) || 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n}x ${k}`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: BUMP });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/analytics' }); await Page.loadEventFired(); await coralReady(ev);
        await waitFor(`!!document.querySelector('#cost-view, .cost-header, [data-view="analytics"]')`, 'the Analytics page', 15000).catch(() => {});
        await new Promise(r => setTimeout(r, SETTLE_MS)); await ev(framesJs(4)); // the first load, its follow-ups and the shell's start-up checks finish
        const route = await ev('location.pathname');
        log = []; const t0 = Date.now();
        await new Promise(r => setTimeout(r, WINDOW_MS));
        const shown = log.slice(); log = null;
        console.log(`[INFO] ${route}: ${shown.length} requests in ${Math.round((Date.now() - t0) / 1000)} s\n  ` + summary(shown).join('\n  '));
        check(/analytics/.test(route), 'the page stayed on Analytics', { route });
        check(shown.length <= LIMIT, `idle Analytics makes at most ${LIMIT} API requests in ${WINDOW_MS / 1000} s`, { count: shown.length });
        // A hidden tab: the Analytics page's own reads stop (the shell's one light poll may go on, slower).
        await Emulation.setFocusEmulationEnabled({ enabled: false }).catch(() => {});
        await ev(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
        await new Promise(r => setTimeout(r, 1000)); // sleep-ok: requests already in flight when the tab hid finish before the hidden count starts
        log = [];
        await new Promise(r => setTimeout(r, WINDOW_MS / 2));
        const hidden = log.slice(); log = null;
        console.log(`[INFO] hidden: ${hidden.length} requests in ${WINDOW_MS / 2000} s\n  ` + summary(hidden).join('\n  '));
        const own = hidden.filter(r => /^\/api\/(cost|analytics|usage|resource-spread|stats)/.test(r.path) || /analytics|cost_/.test(r.by));
        check(own.length === 0, 'a hidden tab makes no Analytics requests', summary(own));
        check(hidden.length <= Math.ceil(LIMIT / 4), `a hidden tab makes at most ${Math.ceil(LIMIT / 4)} requests in ${WINDOW_MS / 2000} s`, { count: hidden.length });
        // Usage moved while the tab was away: on coming back the page looks at once, sees new totals and reads the rest (its chart's timeseries among them).
        await ev(`window.__bumpUsage = 1; true`);
        log = [];
        await ev(`(() => { delete document.visibilityState; delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
        const until = Date.now() + 8000; while (Date.now() < until && !log.some(r => r.path === '/api/token-usage/timeseries')) await new Promise(r => setTimeout(r, 100));
        const back = log.slice(); log = null;
        check(back.some(r => r.path === '/api/token-usage/summary') && back.some(r => r.path === '/api/token-usage/timeseries'), 'back on the tab with new usage, the page reads it all again within seconds', summary(back));
        // Busy: totals move at every look. The whole page is read at most once in any 2 minutes (main read it every 15 s, ~7 times here), so 110 s hold at most one read of its charts.
        await ev(`window.__bumpEach = true; true`);
        log = [];
        await new Promise(r => setTimeout(r, BUSY_MS));
        const busy = log.slice(); log = null;
        const reads = busy.filter(r => r.path === '/api/token-usage/timeseries').reduce((a, r) => (a.length && r.t - a[a.length - 1] < 3000 ? a : [...a, r.t]), []).length;
        console.log(`[INFO] busy: ${busy.length} requests in ${BUSY_MS / 1000} s, ${reads} whole-page reads\n  ` + summary(busy).join('\n  '));
        check(reads <= 1, `totals moving all the time: the whole page is read at most once in ${BUSY_MS / 1000} s`, { reads, count: busy.length });
    } finally {
        await client.close();
    }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
