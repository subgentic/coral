// Task #27259 (Inbox Artifacts, part 2): two things that took the main thread before a screen could draw.
// 1. Opened on Artifacts by name (openInboxFolder, as a goal's Open all Artifacts does), the Inbox started Needs you's reads (its questions, reviews, proposals) and the other
//    folders' counts at once, beside the Artifacts list's own read: on a busy Coral they held the main thread and the request lanes for about a second before the list drew.
//    Now they wait for the list's first rows: no /api/operator-asks read starts before the first Artifacts row is in the page.
// 2. A phone's first open: session_rows.js asked for phone_cards.js once per row while it loaded, and each ask queued its own full redraw of the agent list for when it came
//    (render.js did the same per render for status_groups.js and usage_limit.js, status_groups.js per row for pins.js). With 143 agents that was 143 redraws in one 1.6 to
//    3.6 s task. Now one redraw is queued per module: with ROWS agents the list draws at most 3 times in any one frame (30 before, with 16).
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const ROWS = 16;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const MOD = `(window.__coralStatic || '/static/')`, failures = [];
    let sid = null, name = null;
    const check = (ok, msg) => { if (!ok) failures.push(msg); };
    const load = async () => { await Page.navigate({ url: BASE + '/?r=' + Math.random().toString(36).slice(2) }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    // every agent-list draw from the page's first script on (ready.js's event), and the frame it fell in
    const COUNT = `(() => { window.__draws = 0; window.__rows = 0; window.__perFrame = {}; let frame = 0; const tick = () => { frame++; requestAnimationFrame(tick); }; requestAnimationFrame(tick); /* raf-ok: counts frames, the test's own clock */ addEventListener('coral:live-list-rendered', e => { window.__draws++; window.__rows = e.detail?.count || 0; window.__perFrame[frame] = (window.__perFrame[frame] || 0) + 1; }); })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: COUNT });
        await load();
        // a terminal agent uploads one file, so the Artifacts folder has a row (default mode: its session id, no token)
        const launch = await ev(`fetch('/api/sessions/launch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ working_dir: ${JSON.stringify(require('node:os').tmpdir())}, agent_type: 'terminal', display_name: 'First Rows QA' }) }).then(r => r.json())`);
        sid = launch.session_id; name = launch.session_name || launch.name;
        const up = await ev(`fetch('/api/agent/artifacts?session_id=${sid}', { method: 'POST', headers: { 'X-Artifact-Name': 'first-rows-${Date.now().toString(36)}.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: '# First rows\\n\\nAn artifact for the Artifacts folder.' }).then(r => r.status)`);
        if (up !== 201) throw new Error('the artifact upload answered ' + up);

        // 1. Artifacts named: its first row before any Needs you question read
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await ev(`localStorage.clear(); sessionStorage.clear(); true`);
        await load();
        for (let i = 0; i < 3; i++) await ev(framesJs(6));
        await ev(`(() => { performance.clearResourceTimings(); performance.setResourceTimingBufferSize(5000); /* a full buffer (250 by default) records no later read */ window.__t0 = performance.now(); window.__firstRow = 0; new MutationObserver(() => { if (!window.__firstRow && document.querySelector('#group-table-view .inbox-artifacts-row')) window.__firstRow = performance.now(); }).observe(document.body, { childList: true, subtree: true }); return true; })()`);
        await ev(`import(${MOD} + 'inbox_tab.js').then(m => { m.openInboxFolder('artifacts'); return true; })`);
        await waitFor(`!!window.__firstRow`, 'the Artifacts folder draws its first row', 15000);
        await waitFor(`performance.getEntriesByType('resource').some(e => e.startTime >= window.__t0 && /\\/api\\/operator-asks/.test(e.name))`, 'Needs you reads its questions once the list is in', 15000);
        const order = await ev(`(() => { const asks = performance.getEntriesByType('resource').filter(e => e.startTime >= window.__t0 && /\\/api\\/operator-asks/.test(e.name)); return { row: Math.round(window.__firstRow - window.__t0), asks: asks.map(e => Math.round(e.startTime - window.__t0)) }; })()`);
        console.log('  artifacts named: first row at ' + order.row + ' ms, question reads at ' + JSON.stringify(order.asks));
        check(order.asks.every(t => t >= order.row), `Needs you's question read started at ${order.asks[0]} ms, before the first Artifacts row at ${order.row} ms`);

        // 2. A phone's first open with ROWS agents (the harness's mocked list): the agent list is not drawn once per row
        const seed = Array.from({ length: ROWS }, (_, i) => ({ name: `first-open-${i + 1}`, prefix: 'F', n: 2, sleeping: false, display_name: `First Open ${i + 1}`, session_id: `first-open-${i + 1}-id` }));
        await Page.addScriptToEvaluateOnNewDocument({ source: `window.__qaSeed = ${JSON.stringify(seed)};` });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        await ev(`localStorage.clear(); sessionStorage.clear(); true`);
        await load();
        await waitFor(`window.__rows >= ${ROWS}`, `390: the list draws the ${ROWS} agents`, 15000);
        for (let i = 0; i < 5; i++) await ev(framesJs(10));
        const { draws, most } = await ev(`({ draws: window.__draws, most: Math.max(0, ...Object.values(window.__perFrame)) })`);
        console.log(`  390 first open: the agent list drew ${draws} times with ${ROWS} agents, at most ${most} in one frame`);
        check(most <= 3, `390 first open drew the agent list ${most} times in one frame with ${ROWS} agents (a redraw per row while phone_cards.js loaded)`);

        if (failures.length) { console.error('FAIL inbox_artifacts_first:\n  ' + failures.join('\n  ')); process.exitCode = 1; }
        else console.log('PASS inbox_artifacts_first');
    } catch (e) { console.error('FAIL inbox_artifacts_first:', e.message); process.exitCode = 1; }
    finally {
        if (sid) await ev(`fetch('/api/sessions/live/${encodeURIComponent(name)}/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: '${sid}' }) }).then(r => r.status)`).catch(() => {});
        await client.close();
    }
})();
