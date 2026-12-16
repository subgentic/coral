// Needs you on a busy board (task #27105, from Beta Tester 1's walk, task #27014 M1): 230 questions with glossary words, 40 files, agents asking every 2 s (helpers/needs_busy_fixture.js).
// The page must answer: no long task over 200 ms while the list loads, while it scrolls (top, middle, end and back), and while new questions arrive, at 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const busy = require('./helpers/needs_busy_fixture');
const BASE = require('./test_base').BASE;
const LIMIT_MS = 200;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [], teams = busy.teamNames();
    const check = (ms, what) => { const worst = Math.max(0, ...ms); console.log(`MEASURE ${what}: longest task ${worst} ms, ${ms.length} over 50 ms ${JSON.stringify(ms.slice(0, 12))}`); if (worst > LIMIT_MS) problems.push(`${what}: ${worst} ms`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await busy.setup(ev, waitFor, teams);
            await ev(`document.fonts.ready.then(() => ${framesJs(10)})`);
            console.log(`MEASURE ${width} board ${JSON.stringify(await busy.shape(ev))}`);
            check(await busy.longTasks(ev), `${width} load`);
            for (const at of [0.5, 1, 0.36, 0]) {
                await ev(`(() => { const s = document.getElementById('group-table-view'); s.scrollTop = (s.scrollHeight - s.clientHeight) * ${at}; return true; })()`);
                await ev(framesJs(4));
            }
            check(await busy.longTasks(ev), `${width} scroll`);
            console.log(`MEASURE ${width} after scrolling ${JSON.stringify(await busy.shape(ev))}`);
            await busy.startAsking(ev);
            const r0 = await ev('window.__needsBusy.reads');
            await waitFor(`window.__needsBusy.reads >= ${r0 + 3} && document.querySelectorAll('.needs-ledger .nl-question').length >= ${busy.QUESTIONS + 3}`, `${width}: 3 new questions drawn`, 30000);
            await ev(framesJs(6)); await busy.stopAsking(ev);
            check(await busy.longTasks(ev), `${width} new questions`);
        }
        assert.deepEqual(problems, [], `Needs you on a busy board: no long task over ${LIMIT_MS} ms`);
    } finally { await busy.stopAsking(ev); await busy.removeTeams(ev, teams); await client.close(); }
    console.log('PASS Needs you stays responsive on a busy board: load, scroll and new questions');
})().catch(e => { console.error(e); process.exit(1); });
