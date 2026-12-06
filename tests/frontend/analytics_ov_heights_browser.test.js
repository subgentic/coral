// Analytics Overview: nothing grows after first paint (task #24616, goal #376: "page height moves under 32 px after first paint"). On a busy Coral the late reads grew the view by 3.7k px at 1280 and
// 12k px at 390 (task #24599's measure: Waste's first page of 50 agents, Cost by team's legend, the chart switches arriving in the card headers). The late reads are held here: Waste (60 agents), Limit
// waits (30 lines), and every timeseries read (Cost by team answered with 12 teams), so the page is drawn with all of them waiting; then they all answer. Asserted at 1280 and at 390: the view's height and
// each Overview card's height move under 32 px from the held page to the answered one (the view's height without the line "nothing counted in this range", which the test server's empty totals add
// under the cards, below everything the reader sees), and the long parts (the per-agent tables) scroll inside their card. Fails first on main 337ee4362f.
// Isolated dev server; the reads are answered in the page (no agents). CORAL_SCREENSHOT_DIR keeps the held and answered page at each width.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { coralReady, framesJs } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const WASTE = () => ({
    days_asked: 1, team: '', generated_at: new Date().toISOString(),
    totals: { input_tokens: 1000, reread_tokens: 560, reread_share: 0.56, cache_expiries: 14, idle_compactions: 3 },
    rows: Array.from({ length: 60 }, (_, i) => ({ agent: `Agent ${i + 1}`, input_tokens: 10, reread_tokens: 5, reread_share: 0.5, cache_expiries: 1, idle_compactions: 0 })),
});
const WAITS = () => ({
    days_asked: 1, team: '', generated_at: new Date().toISOString(), tracking: true, waiting: 0, teams: ['alpha', 'beta'],
    totals: { waits: 30, at_reset: 20, early: 10 },
    rows: Array.from({ length: 30 }, (_, i) => ({ agent: `Agent ${i + 1}`, day: '2026-12-05', waits: 1, at_reset: 1, early: 0 })),
});
const TEAMS = Array.from({ length: 12 }, (_, i) => ({ key: `team-${i + 1}`, label: `Seed Team ${i + 1}` }));
const CARDS = ['cost-team-section', 'cost-limit-waits-section', 'cost-waste-section'];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const run = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    // a shot of the whole view: the window is made as tall as the view for the shot (the view scrolls inside the page), then put back
    const shot = async (n, w, h, mobile) => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true });
        const tall = await ev(`(() => { const v = document.getElementById('cost-dashboard-view'); return Math.min(6000, Math.ceil(v.getBoundingClientRect().top + v.scrollHeight)); })()`);
        await Emulation.setDeviceMetricsOverride({ width: w, height: Math.max(h, tall), deviceScaleFactor: 1, mobile }); await ev(framesJs(2));
        fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await ev(framesJs(2)); };
    const look = () => ev(`(() => { const v = document.getElementById('cost-dashboard-view'), spend = document.getElementById('cost-spend-over-title').closest('section');
        const h = e => (e ? Math.round(e.getBoundingClientRect().height) : null);
        const note = document.getElementById('cost-counts-note'), noteH = note && note.getClientRects().length ? Math.round(note.getBoundingClientRect().height + parseFloat(getComputedStyle(note).marginTop) + parseFloat(getComputedStyle(note).marginBottom)) : 0;
        return { view: v.scrollHeight - noteH, note: noteH, cardsEnd: Math.round(document.getElementById('cost-waste-section').getBoundingClientRect().bottom - v.getBoundingClientRect().top + v.scrollTop), spend: h(spend), ${CARDS.map(c => `'${c}': h(document.getElementById('${c}'))`).join(', ')} }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [tag, w, h, mobile] of [['1280', 1280, 900, false], ['390', 390, 844, true]]) {
            await run(`${tag}: the Overview's height moves under 32 px from the held reads to their answers`, async () => {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
                // the late reads wait until window.__hold.go(); Cost by team (timeseries by team) is answered with 12 teams over the last two days, every other timeseries read by the server
                await ev(`(() => { const held = []; window.__hold = { held, go: () => { window.__hold.open = true; held.splice(0).forEach(f => f()); } };
                    const R = window.fetch.bind(window), json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    const teams = ${JSON.stringify(TEAMS)}, hour = 3600000, now = Math.floor(Date.now() / hour) * hour;
                    const byTeam = () => ({ buckets: Array.from({ length: 49 }, (_, i) => ({ bucket: new Date(now - (48 - i) * hour).toISOString(), series: teams.map((t, k) => ({ ...t, cost_usd: 1 + k / 10, num_requests: 3 })) })) });
                    const later = answer => (window.__hold.open ? answer() : new Promise(res => held.push(() => res(answer()))));
                    window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                        if (url.pathname === '/api/analytics/waste') return later(() => json(${JSON.stringify(WASTE())}));
                        if (url.pathname === '/api/analytics/limit-waits') return later(() => json(${JSON.stringify(WAITS())}));
                        if (url.pathname === '/api/token-usage/timeseries') return later(() => (url.searchParams.get('group_by') === 'team' ? json(byTeam()) : R(u, o)));
                        return R(u, o); };
                    return true; })()`);
                await ev(`window.switchNavTab('tokens'); true`);
                await waitFor(`document.getElementById('cost-page').getClientRects().length > 0 && window.__hold.held.length >= 3 && !!document.getElementById('cost-waste-section').getClientRects().length`, `${tag}: the Overview is drawn with its late reads waiting`, 15000);
                await ev(framesJs(2));
                const held = await look();
                await shot(`analytics-ov-${tag}-held`, w, h, mobile);
                await ev(`window.__hold.go(); true`);
                await waitFor(`!!document.querySelector('#cost-waste .lw-card') && !!document.querySelector('#cost-limit-waits .lw-card') && !!document.querySelector('#cost-series-overview .viz-legend') && !!document.querySelector('#cost-team-show .btn')`, `${tag}: Waste, Limit waits and Cost by team answered`, 15000);
                await ev(framesJs(2));
                const done = await look();
                await shot(`analytics-ov-${tag}-answered`, w, h, mobile);
                const moved = Object.keys(held).filter(k => k !== 'note').filter(k => Math.abs(done[k] - held[k]) >= 32).map(k => `${k} ${held[k]} -> ${done[k]}`);
                assert.deepEqual(moved, [], `${tag}: these grew or shrank by 32 px or more when their reads answered: ${moved.join('; ')} (held ${JSON.stringify(held)}, answered ${JSON.stringify(done)})`);
                const scrolls = await ev(`['cost-limit-waits', 'cost-waste'].map(id => { const s = document.querySelector('#' + id + ' .lw-card > :last-child'); return s && s.scrollHeight > s.clientHeight + 10 && getComputedStyle(s).overflowY === 'auto'; })`);
                assert.deepEqual(scrolls, [true, true], `${tag}: the long tables of Limit waits and Waste scroll inside their card`);
            });
        }
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
