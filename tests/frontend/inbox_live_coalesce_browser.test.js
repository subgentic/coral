// cdp-timeout: 240 (35 s for every old per-list timer to run out, then the burst and the question)
// Task #24634 (goal #376: an idle page asks for little): the Inbox's lists are read when their change signature on the live feed moved (inbox_rev.js), not each
// time a live update comes and a list's own 15-30 s have passed. Left open on Analytics past every old timer, a burst of 30 live updates within a second, in which
// only the questions' signature moves, reads the questions once and no other list. Then a real question posted to the board shows in the page within 2 s: the
// server kicks the feed when a question is written. Isolated runner server, no agent launched.
'use strict';
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { BASE } = require('./test_base');
// The lists Needs you reads, by the path that reads each.
const LISTS = [['asks', /^\/api\/operator-asks$/], ['proposals', /^\/api\/proposals$/], ['runs', /^\/api\/(scheduled|workflows)\/runs\/recent$/], ['goals', /^\/api\/goals$/],
    ['waiting', /^\/api\/waiting-on-agent$/], ['grants', /^\/api\/relayed-grant-notices$/], ['device_keys', /^\/api\/needs-you$/], ['links', /^\/api\/cloud\/link-requests$/],
    ['skills', /^\/api\/skills$/], ['artifacts', /^\/api\/team-artifacts$/]]; // (not /api/settings: the burst's made-up agent row reads it on any build, Inbox or not)
const IDLE_MS = 35000;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const { Network } = client;
    const failures = [], check = (ok, label, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(label); };
    const origin = new URL(BASE).origin, B = 'coal-' + Date.now().toString(36);
    let log = null;
    Network.requestWillBeSent(e => {
        if (!log) return;
        const u = new URL(e.request.url, origin);
        if (u.origin !== origin) return;
        const hit = LISTS.find(([, re]) => re.test(u.pathname));
        if (hit) log.push({ t: Date.now(), kind: hit[0], path: u.pathname + u.search });
    });
    const byKind = list => list.reduce((m, r) => ({ ...m, [r.kind]: (m[r.kind] || 0) + 1 }), {});
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    try {
        await Network.enable(); await Page.enable();
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/analytics' }); await Page.loadEventFired(); await coralReady(ev);
        const sub = await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Dev', job_title: 'Dev' });
        check(sub.status === 200, 'a member on a test board', sub);
        // Past every old per-list timer (15 s questions, 20 s proposals, grants and link requests, 30 s runs, goals, skills and reviews): any read now is one a live update set off.
        await new Promise(r => setTimeout(r, IDLE_MS)); // sleep-ok: the old timers have to run out for the burst to tell the two ways apart
        log = [];
        const sent = await ev(`(async () => {
            const ws = await import((window.__coralStatic || '/static/') + 'websocket.js'), { state } = await import((window.__coralStatic || '/static/') + 'state.js');
            const all = state.inboxRev; if (!all || !('asks' in all)) return -1; // the feed's first frame carried every list's signature
            const now = Date.now();
            for (let i = 0; i < 30; i++) {
                ws.handleCoralMessage({ type: 'coral_diff', changed: [{ name: 'coal-agent', session_id: 'coal-agent', agent_type: 'claude', server: 'local', status: 'working', display_name: 'burst ' + i }], inbox_rev: { ...all, asks: 'burst-' + now + '-' + i } }); // a row that changes, as a working agent's does; every kind, as the server sends them, only the questions' moved
                await new Promise(r => setTimeout(r, 25));
            }
            const took = Date.now() - now; ws.handleCoralMessage({ type: 'coral_diff', removed: ['coal-agent'] }); return took; })()`);
        await new Promise(r => setTimeout(r, 3500)); // sleep-ok: the one look after the burst (1 s) and its reads land; any read set off by a frame of the burst would be inside this
        const burst = log.slice(); log = null;
        check(sent >= 0, 'the live feed carries the Inbox signatures', { sent });
        const counts = byKind(burst);
        console.log(`[INFO] 30 live updates in ${sent} ms, the questions' signature moving: ${JSON.stringify(counts)}\n  ` + burst.map(r => `${r.t - burst[0]?.t || 0} ms ${r.path}`).join('\n  '));
        check((counts.asks || 0) === 1, 'the questions are read once for the whole burst', counts);
        const others = Object.keys(counts).filter(k => k !== 'asks');
        check(others.length === 0, 'no other list is read: nothing else moved', counts);

        // A real question on the board: the server kicks the feed, and the page shows it within 2 s.
        const marker = 'coalesce check ' + Date.now().toString(36);
        await ev(`(async () => { window.__asksMod = await import((window.__coralStatic || '/static/') + 'operator_asks.js'); return true; })()`);
        const t0 = Date.now();
        const posted = await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Dev', content: `@Operator ${marker}: may I merge?`, ask: true });
        check(posted.status === 200, 'Dev asks the Operator a question', posted);
        let shown = null;
        try { await waitFor(`window.__asksMod.operatorAsks().some(a => String(a.text || '').includes(${JSON.stringify(marker)}))`, 'the new question in Needs you', 6000); shown = Date.now() - t0; } catch { shown = null; }
        console.log(`[INFO] the question showed ${shown === null ? 'not within 6 s' : `after ${shown} ms`}`);
        check(shown !== null && shown <= 2000, 'a new question shows within 2 s on Analytics', { ms: shown });
    } finally {
        await removeBoards(ev, [B]).catch(() => {});
        await client.close();
    }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
