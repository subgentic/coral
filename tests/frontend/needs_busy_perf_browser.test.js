// cdp-manual: fails only under full-gate load, task #27563, re-enable next release; run it by hand with --only needs_busy_perf
// Needs you on a busy board (task #27105, from Beta Tester 1's walk, task #27014 M1): 230 questions with glossary words, 40 files, agents asking every 2 s (helpers/needs_busy_fixture.js).
// While new questions arrive, at 1280 and at 390, the page must not make the list again: the elements it makes, its style recalculations and its layouts per question read are counted
// (task #27429, the Orchestrator's ruling: counted, not timed, so the limit holds on any machine, as perf_budgets does). Before task #27239 each read made all 345 rows only to compare
// them (about 11,800 elements a read, base 046cee9745); now about 3,700. The longest task is still printed, with a warning over 200 ms (x the stress run's CPU throttle), but it is not
// the gate: on a shared machine (the mini) another process's load alone moved it from 463 to 1,245 ms between windows of the same code. The load and the scroll (top, middle, end and
// back) are measured and printed (the first draw of 230 rows is one long task); the Orchestrator's ruling on task #27105.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const busy = require('./helpers/needs_busy_fixture');
const BASE = require('./test_base').BASE;
const LIMIT_MS = 200 * (Number(process.env.CDP_CPU_THROTTLE) || 1); // the time warning: a stress run slows the CPU (--cpu-throttle), and the line grows with it
// per question read, from the head of task #27429 on mac-heavy (the same on every run: elements 3,700-3,810, style recalculations 7-17, layouts 2-6) with room to spare
const MAX_PER_READ = { made: 4400, style: 24, layout: 9 };
// every element the page makes (createElement, cloneNode) and every Needs you row put on the page, counted from the first script on
const COUNTER = `(() => { const C = window.__made = { el: 0, rows: 0 }; const ce = Document.prototype.createElement; Document.prototype.createElement = function (...a) { C.el++; return ce.apply(this, a); };
    const cn = Node.prototype.cloneNode; Node.prototype.cloneNode = function (d) { C.el++; return cn.call(this, d); };
    addEventListener('DOMContentLoaded', () => new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.matches?.('.nl-row')) C.rows++; }).observe(document.body, { childList: true, subtree: true })); })()`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [], teams = busy.teamNames();
    const check = (ms, what, warn = false) => { const worst = Math.max(0, ...ms); console.log(`MEASURE ${what}: longest task ${worst} ms, ${ms.length} over 50 ms ${JSON.stringify(ms.slice(0, 12))}`); if (warn && worst > LIMIT_MS) console.log(`WARNING ${what}: longest task ${worst} ms, over ${LIMIT_MS} ms (printed, not a gate: task #27429)`); };
    const metrics = async () => Object.fromEntries((await client.Performance.getMetrics()).metrics.map(m => [m.name, m.value])), made = () => ev('JSON.stringify(window.__made)').then(JSON.parse);
    try {
        await client.Performance.enable(); await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: COUNTER });
        // alerts already offered: the waiting questions would bring the offer strip once, and its arrival restyles the whole page (a value on the root, the body's flags), which is not
        // what this suite measures (alerts_offer_*_browser cover it); needs_bulk_steady and needs_rows_soak do the same
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-alerts-offered', '1'); localStorage.setItem('coral-alerts-reoffered', '1');` });
        for (const offered of [true, false]) for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            if (!offered) await ev(`(() => { localStorage.removeItem('coral-alerts-offered'); localStorage.removeItem('coral-alerts-reoffered'); function N() {} N.permission='default'; window.Notification=N; window.__offerDraws=0; new MutationObserver(ms=>{for(const m of ms)for(const n of m.addedNodes)if(n.id==='alerts-offer-banner')window.__offerDraws++;}).observe(document.body,{childList:true}); return true; })()`);
            await busy.setup(ev, waitFor, teams);
            if (!offered) {
                await waitFor(`!!document.getElementById('alerts-offer-banner')`, 'first alerts offer on the busy board', 10000);
                await ev(framesJs(10));
                await ev(`window.__offerStyleWrites=0; window.__offerStyleObserver=new MutationObserver(ms=>window.__offerStyleWrites+=ms.length); window.__offerStyleObserver.observe(document.documentElement,{attributes:true,attributeFilter:['style']}); true`);
            }
            console.log(`MEASURE alerts already offered: ${offered}`);
            await ev(`document.fonts.ready.then(() => ${framesJs(10)})`);
            console.log(`MEASURE ${width} board ${JSON.stringify(await busy.shape(ev))}`);
            check(await busy.longTasks(ev), `${width} load`, false);
            for (const at of [0.5, 1, 0.36, 0]) {
                await ev(`(() => { const s = document.getElementById('group-table-view'); s.scrollTop = (s.scrollHeight - s.clientHeight) * ${at}; return true; })()`);
                await ev(framesJs(4));
            }
            check(await busy.longTasks(ev), `${width} scroll`, false);
            console.log(`MEASURE ${width} after scrolling ${JSON.stringify(await busy.shape(ev))}`);
            await busy.longTasks(ev); // drain what the pause since the last scroll recorded
            const m0 = await metrics(), c0 = await made(), r0 = await ev('window.__needsBusy.reads');
            await busy.startAsking(ev);
            await waitFor(`window.__needsBusy.reads >= ${r0 + 3} && document.querySelectorAll('.needs-ledger .nl-question').length >= ${busy.QUESTIONS + 3}`, `${width}: 3 new questions drawn`, 30000);
            await ev(framesJs(6)); await busy.stopAsking(ev);
            const m1 = await metrics(), c1 = await made(), reads = await ev('window.__needsBusy.reads') - r0;
            check(await busy.longTasks(ev), `${width} new questions`, true);
            const per = { made: Math.round((c1.el - c0.el) / reads), style: +((m1.RecalcStyleCount - m0.RecalcStyleCount) / reads).toFixed(1), layout: +((m1.LayoutCount - m0.LayoutCount) / reads).toFixed(1) };
            console.log(`MEASURE ${width} new questions, per read (${reads} reads, ${c1.rows - c0.rows} rows put on the page): ${JSON.stringify(per)}`);
            for (const k of Object.keys(MAX_PER_READ)) if (per[k] > MAX_PER_READ[k]) problems.push(`${width} offered=${offered}: ${k} ${per[k]} a read, at most ${MAX_PER_READ[k]}`);
            if (!offered) { // after every window: still one strip, and no write of the root style
                assert.equal(await ev('window.__offerDraws'), 1, 'new questions keep one alerts strip');
                assert.equal(await ev('window.__offerStyleWrites'), 0, 'new questions cause no alerts root-style invalidation');
                await ev('window.__offerStyleObserver.disconnect(); true');
            }
        }
        assert.deepEqual(problems, [], `Needs you on a busy board: new questions do not make the list again (${JSON.stringify(MAX_PER_READ)} a read)`);
    } finally { await busy.stopAsking(ev); await busy.removeTeams(ev, teams); await client.close(); }
    console.log('PASS Needs you stays responsive on a busy board while new questions arrive');
})().catch(e => { console.error(e); process.exit(1); });
