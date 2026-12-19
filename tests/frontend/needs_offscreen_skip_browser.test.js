// Task #28134 (follow-up to #28056 and #27563): laid Needs you rows must keep off-screen skipping
// (content-visibility: auto) so a new question on a 230-question list does not pay a full-list
// style/layout cost, AND jumping scrollTop into skipped rows at 1280 or 390 must keep maxDelta 0
// with zero layout shifts both on unlock and after rows re-mark.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const busy = require('./helpers/needs_busy_fixture');
const BASE = require('./test_base').BASE;

// Machine-independent style-recalc ratio (new question vs first load of 230 rows):
// ~0.055-0.060 with content-visibility: auto vs ~0.27-0.31 with contain: content (#28134).
const MAX_STYLE_RATIO = 0.15;
const THROTTLE = Number(process.env.CDP_CPU_THROTTLE) || 1;
const MAX_STYLE_MS = 250 * THROTTLE; // ~80 ms at 1x / ~310 ms at 4x with skip vs ~400 ms / ~1650 ms without

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const teams = busy.teamNames();
    const metrics = async () => Object.fromEntries((await client.Performance.getMetrics()).metrics.map(m => [m.name, m.value]));
    const problems = [];
    try {
        await client.Performance.enable();
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-alerts-offered', '1'); localStorage.setItem('coral-alerts-reoffered', '1');` });

        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            await coralReady(ev);

            // 1. First load of 230 questions + 40 review files
            const loadM0 = await metrics();
            const loadT0 = Date.now();
            await busy.setup(ev, waitFor, teams);
            await ev(`document.fonts.ready.then(() => ${framesJs(6)})`);
            const loadWallMs = Date.now() - loadT0;
            const loadM1 = await metrics();
            const firstLoadStyleMs = +((loadM1.RecalcStyleDuration - loadM0.RecalcStyleDuration) * 1000).toFixed(1);
            await busy.longTasks(ev);

            // Wait for markLaid to mark every row
            await waitFor(`(() => { const all = document.querySelectorAll('.needs-ledger .ir-row').length; const laid = document.querySelectorAll('.needs-ledger .ir-row[data-laid]').length; return all >= 230 && laid === all; })()`, `${width}: all rows data-laid`, 15000);
            const rowStyle = await ev(`(() => { const r = document.querySelector('.needs-ledger .ir-row[data-laid]'); const cs = r ? getComputedStyle(r) : null; return JSON.stringify({ contentVisibility: cs?.contentVisibility, containIntrinsicSize: cs?.containIntrinsicSize }); })()`).then(JSON.parse);
            if (rowStyle.contentVisibility !== 'auto') problems.push(`${width}: laid row content-visibility is ${rowStyle.contentVisibility}, want auto`);
            if (!rowStyle.containIntrinsicSize || rowStyle.containIntrinsicSize === 'none') problems.push(`${width}: laid row contain-intrinsic-size is ${rowStyle.containIntrinsicSize}, want auto <length>`);

            // 2. Three sequential new-question draws: verify off-screen skip keeps per-question style cost low
            await ev(framesJs(6));
            await busy.longTasks(ev);
            const steps = [];
            for (let i = 0; i < 3; i++) {
                const sm0 = await metrics();
                const drawMs = await ev(`(async () => {
                    const t0 = performance.now();
                    window.__needsBusy.ask();
                    const m = await import((window.__coralStatic || '/static/') + 'operator_asks.js');
                    await m.refreshOperatorAsks(true);
                    await ${framesJs(2)};
                    return Math.round((performance.now() - t0) * 10) / 10;
                })()`);
                const sm1 = await metrics();
                const lt = await busy.longTasks(ev);
                steps.push({
                    drawMs,
                    longestTaskMs: Math.max(0, ...lt),
                    styleMs: +((sm1.RecalcStyleDuration - sm0.RecalcStyleDuration) * 1000).toFixed(1),
                    layoutMs: +((sm1.LayoutDuration - sm0.LayoutDuration) * 1000).toFixed(1),
                });
                await waitFor(`document.querySelectorAll('.needs-ledger .ir-row:not([data-laid])').length === 0`, `${width}: new row marked data-laid`, 10000);
                await busy.longTasks(ev);
            }
            const avgStyleMs = +(steps.reduce((s, x) => s + x.styleMs, 0) / steps.length).toFixed(1);
            const avgDrawMs = +(steps.reduce((s, x) => s + x.drawMs, 0) / steps.length).toFixed(1);
            const styleRatio = firstLoadStyleMs > 0 ? +(avgStyleMs / firstLoadStyleMs).toFixed(3) : 1;
            console.log(`MEASURE ${width}: firstLoad=${loadWallMs}ms (style=${firstLoadStyleMs}ms), newQuestion avgDraw=${avgDrawMs}ms avgStyle=${avgStyleMs}ms ratio=${styleRatio} (cap ${MAX_STYLE_RATIO}, ${MAX_STYLE_MS}ms)`);
            if (styleRatio > MAX_STYLE_RATIO) problems.push(`${width}: new-question style ratio ${styleRatio} (${avgStyleMs}ms / ${firstLoadStyleMs}ms) exceeds ${MAX_STYLE_RATIO}`);
            if (avgStyleMs > MAX_STYLE_MS) problems.push(`${width}: new-question avgStyle ${avgStyleMs}ms exceeds ${MAX_STYLE_MS}ms (CPU x${THROTTLE})`);

            // 3. Scroll-jump zero-shift guard: jumping into previously skipped rows must not trigger CLS or move scrollTop
            for (const frac of [0.5, 0.75, 0]) {
                await waitFor(`document.querySelectorAll('.needs-ledger .ir-row:not([data-laid])').length === 0`, `${width}: rows re-marked before jump ${frac}`, 10000);
                await ev(framesJs(4));
                await ev(`(() => {
                    const box = document.getElementById('group-table-view');
                    const target = Math.round((box.scrollHeight - box.clientHeight) * ${frac});
                    box.scrollTop = target;
                    window.__skipJump = { target, start: performance.now(), maxDelta: 0, shifts: [] };
                    window.__skipObs = new PerformanceObserver(l => {
                        for (const e of l.getEntries()) if (!e.hadRecentInput) {
                            window.__skipJump.shifts.push({ value: +e.value.toFixed(5), sources: e.sources.map(s => s.node?.className || s.node?.tagName || '').slice(0, 3) });
                        }
                    });
                    window.__skipObs.observe({ type: 'layout-shift' });
                    return true;
                })()`);
                await waitFor(`(() => { const box = document.getElementById('group-table-view'), p = window.__skipJump; p.maxDelta = Math.max(p.maxDelta, Math.abs(box.scrollTop - p.target)); return performance.now() - p.start >= 900; })()`, `${width}: scroll jump ${frac} observation`, 5000);
                const jump = await ev(`(() => { window.__skipObs.disconnect(); const box = document.getElementById('group-table-view'), p = window.__skipJump; return JSON.stringify({ target: p.target, end: box.scrollTop, maxDelta: p.maxDelta, shifts: p.shifts }); })()`).then(JSON.parse);
                if (jump.maxDelta > 0) problems.push(`${width} jump ${frac}: scrollTop moved maxDelta=${jump.maxDelta} (target=${jump.target}, end=${jump.end})`);
                if (jump.shifts.length > 0) problems.push(`${width} jump ${frac}: unexpected layout shifts ${JSON.stringify(jump.shifts)}`);
            }
        }
        assert.deepEqual(problems, [], 'Needs you off-screen skip and scroll-jump stability failed');
    } finally {
        await busy.stopAsking(ev);
        await busy.removeTeams(ev, teams);
        await client.close();
    }
    console.log('PASS Needs you keeps off-screen row skipping without scroll-jump layout shifts');
})().catch(e => { console.error(e); process.exit(1); });
