// Task #24213: the Spread panel in the Analytics view Resource queue: per computer the slots held now and the runs of the last 4 hours, and the three acceptance lines, at 1280 and 390 (nothing sideways on a phone).
const assert = require('node:assert/strict');
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const today = new Date().toISOString().slice(0, 10);
const dayAgo = back => new Date(Date.parse(today + 'T00:00:00Z') - back * 86400000).toISOString().slice(0, 10);
// seven days ending today; the queue went live on the day two days ago (so six days before it ends... five before, two since in whole days)
const SPREAD = { boxes: [
    { box: 'epoch-go', slots: 2, held: 1, runs: 14, test_runs: 12, by_kind: { 'go test': 9, 'node (CDP)': 3 } },
    { box: 'mac-heavy', slots: 2, held: 0, runs: 6, test_runs: 4, by_kind: { 'go test': 4 } },
    { box: 'mini', slots: 1, held: 0, runs: 0, test_runs: 0 }],
    boxes_used: 2, long_waits: [{ resource: 'mac-heavy', waited_s: 420, free_box: 'epoch-go', ended: true }], fallbacks: [], setup_faults: 1, accepted_boxes: false, accepted_waits: false, accepted_falls: true, dropped: 0 };
const BODY = () => ({
    days_asked: 7, generated_at: new Date().toISOString(), go_live: dayAgo(2) + 'T16:00:00Z', queue: true, history: true, dropped: 0, spread: SPREAD,
    resources: [{ resource: 'mac-heavy', slots: 1, claims: 23, busy_pct: 61, wait_median_s: 120, wait_p90_s: 660, at_once_pct: 40, auto: 19, hand: 4, refused: 3, kicked: 1, expired: 0 }, { resource: 'mini', slots: 1, claims: 4, busy_pct: 12.5, wait_median_s: 0, wait_p90_s: 30, at_once_pct: 100, auto: 0, hand: 4, refused: 0, kicked: 0, expired: 1 }],
    by_agent: [{ agent: 'Frontend Dev', holds: 9, hours: 4.5 }, { agent: 'QA Engineer', holds: 7, hours: 2 }, { agent: 'Backend Dev', holds: 1, hours: 0.25 }],
    by_pattern: [{ pattern: 'go test ./...', holds: 12 }, { pattern: 'npm run test:cloud', holds: 5 }],
    by_hour: Array.from({ length: 24 }, (_, h) => ({ hour: h, by_resource: h >= 9 && h <= 17 ? { 'mac-heavy': 2, mini: h === 10 ? 1 : 0 } : {} })),
    per_day: Array.from({ length: 7 }, (_, i) => ({ day: dayAgo(6 - i), claims: i, by_resource: { 'mac-heavy': i, mini: i % 2 }, refused: 0, kicked: 0, expired: 0, overlap_mac_min: i < 4 ? 40 + i : 0, overlap_mini_min: i === 1 ? 10 : 0, slot_posts: i < 4 ? 12 - i : 2 })),
    before_after: { cut: dayAgo(2) + 'T16:00:00Z', before: { days: 4.67, overlap_min: 187, slot_posts: 56, overlap_min_per_day: 40, slot_posts_per_day: 12, wait_median_min: 14, wait_samples: 9, runs: 31 }, since: { days: 2, overlap_min: 10, slot_posts: 6, overlap_min_per_day: 5, slot_posts_per_day: 3, wait_median_min: 3, wait_samples: 11, runs: 12 } },
});


(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const results = [];
    const run = async (name, fn) => { try { await fn(); results.push(true); console.log('PASS ' + name); } catch (e) { results.push(false); console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { const R = window.fetch.bind(window);
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/analytics/resource-queue') return Promise.resolve(new Response(JSON.stringify(${JSON.stringify(BODY())}), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                return R(u, o); };
            return true; })()`);
        await ev(`window.switchNavTab('tokens'); true`);
        await waitFor(`document.querySelectorAll('#cost-nav-list .row-btn').length >= 5`, 'the list of views', 10000);
        const open = () => ev(`[...document.querySelectorAll('#cost-nav-list .row-btn')].find(b => /Resource queue/.test(b.textContent)).click(); true`);
        await open();
        await waitFor(`[...document.querySelectorAll('#cost-resource-queue .atab-card h3')].some(h => /Spread across computers/.test(h.textContent))`, 'the Spread panel drawn', 10000);
        const panelText = () => ev(`(() => { const h = [...document.querySelectorAll('#cost-resource-queue .atab-card')].find(c => /Spread across computers/.test(c.querySelector('h3').textContent)); return h ? h.textContent.replace(/\\s+/g, ' ').trim() : ''; })()`);
        for (const [w, mob] of [[1280, false], [390, true]]) {
            await run(`the Spread panel says each computer's slots held and runs, and the three results, at ${w}`, async () => {
                await Emulation.setDeviceMetricsOverride({ width: w, height: mob ? 3600 : 2600, deviceScaleFactor: 1, mobile: mob });
                if (mob) await open();
                await waitFor(`[...document.querySelectorAll('#cost-resource-queue .atab-card h3')].some(h => /Spread across computers/.test(h.textContent))`, 'drawn', 10000);
                const t = await panelText();
                assert.match(t, /epoch-go/); assert.match(t, /1 of 2/); assert.match(t, /go test 9, node \(CDP\) 3/);
                assert.match(t, /mini/);
                assert.match(t, /Not met: Test commands ran on 2 computers \(the goal is 3 or more\)/);
                assert.match(t, /Not met: 1 wait over 5 minutes while a capable, healthy computer had a free slot: mac-heavy 7 min, epoch-go was free/);
                assert.match(t, /Met: No run fell back to a heavier queue after a setup fault \(1 fault\)/);
                const over = await ev(`(() => { const host = document.getElementById('cost-resource-queue').getBoundingClientRect(); const c = [...document.querySelectorAll('#cost-resource-queue .atab-card')].find(c => /Spread across computers/.test(c.querySelector('h3').textContent)).getBoundingClientRect(); return c.right > host.right + 1 || c.left < host.left - 1 || document.documentElement.scrollWidth > innerWidth + 1; })()`);
                assert.equal(over, false, 'nothing sideways at ' + w);
            });
        }
    } finally { await client.close(); }
    if (results.some(r => !r)) process.exitCode = 1; else console.log('PASS resource queue spread panel: the boxes, the three results, 1280 and 390');
})().catch(e => { console.error(e); process.exitCode = 1; });
