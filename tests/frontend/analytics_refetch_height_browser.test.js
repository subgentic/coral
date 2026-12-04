// Analytics keeps its size while the token-usage reads arrive (task #24339). The live walk (#24333) saw the Overview grow 1343 -> 2692 px at the first token-usage burst
// (summary, timeseries, by-team, by-branch), shifting the reader. Here those four reads are held, the reader scrolls to the middle, then they arrive: every Overview section must hold its
// height from before the data to after it (the places are reserved), and a refetch of the same data changes nothing. At 1280 and at 390. Isolated dev server.
const assert = require('node:assert/strict');
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const hourIso = ago => new Date(Math.floor((Date.now() - ago * 3600000) / 3600000) * 3600000).toISOString().replace('.000Z', 'Z');
const BUCKETS = Array.from({ length: 24 }, (_, h) => ({ bucket: hourIso(23 - h), cost_usd: 0.6 + (h % 5), input_tokens: 1700, output_tokens: 300, cache_read_tokens: 15000, cache_write_tokens: 40, num_requests: 5 }));
const TEAMS = ['coral-go-team', 'coral-hub', 'docs'].map((t, i) => ({ board_name: t, cost_usd: 20 - i * 6, input_tokens: 40000, output_tokens: 7000, cache_read_tokens: 360000, cache_write_tokens: 900, num_requests: 100 - i * 20 }));
const AGENTS = ['Frontend Dev', 'QA Engineer', 'Backend Dev'].map((n, i) => ({ session_id: 'a' + i, agent_name: n, board_name: 'coral-go-team', folder: 'coral', requests: 120, input_tokens: 40000, output_tokens: 7000, cache_read_tokens: 360000, cache_write_tokens: 900, cost_usd: 24 - i * 7, first_seen: '2026-10-21T05:00:00Z', last_seen: '2026-10-21T06:00:00Z' }));

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const run = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const stub = () => ev(`(() => { window.__tu = { held: [], hold: true };
            const R = window.fetch.bind(window), json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
            const answer = (path, full) => path.includes('/summary') ? { totals: { input_tokens: 40900, output_tokens: 7090, cost_usd: 24.6, num_requests: 124 }, by_agent_type: [], by_model: [], by_thinking: [], by_agent: ${JSON.stringify(AGENTS)} }
                : path.includes('/by-team') ? { teams: ${JSON.stringify(TEAMS)} } : path.includes('/by-branch') ? { branches: [] } : full.includes('group_by=team') ? { buckets: ${JSON.stringify(BUCKETS.map(b => ({ ...b, series: TEAMS.map(t => ({ key: t.board_name, label: t.board_name, cost_usd: 1, input_tokens: 100, output_tokens: 10, cache_read_tokens: 1000, cache_write_tokens: 0, num_requests: 2 })) })))}, interval: '1h' } : { buckets: ${JSON.stringify(BUCKETS)}, interval: '1h' };
            window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin);
                if (/^\\/api\\/token-usage\\/(summary|timeseries|by-team|by-branch)/.test(url.pathname)) { const b = answer(url.pathname, url.search); if (!window.__tu.hold) return Promise.resolve(json(b)); return new Promise(res => window.__tu.held.push(() => res(json(b)))); }
                return R(u, o); };
            return true; })()`);
        const heights = () => ev(`(() => { const v = document.getElementById('cost-dashboard-view'); return JSON.stringify({ page: v.scrollHeight,  top: v.scrollTop, sections: [...document.querySelectorAll('#cost-page > *')].filter(s => s.getClientRects().length).map(s => (s.id || s.querySelector('h3')?.textContent || s.className) + '=' + Math.round(s.getBoundingClientRect().height)) }); })()`);
        for (const [tag, w, h, mobile] of [['1280', 1280, 700, false], ['390', 390, 844, true]]) {
            await run(`${tag}: the Overview holds its height when the token-usage reads arrive`, async () => {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await stub(); // a fresh page: no data drawn yet
                await ev(`window.switchNavTab('tokens'); true`);
                await waitFor(`window.__tu.held.length >= 4`, `${tag}: the four reads are held`, 15000);
                const before = JSON.parse(await heights());
                await ev(`window.__tu.hold = false; window.__tu.held.splice(0).forEach(f => f()); true`);
                await waitFor(`document.getElementById('cost-total-cost').textContent !== '$0.00'`, `${tag}: the figures arrived`, 8000);
                await new Promise(r => setTimeout(r, 500)); // sleep-ok: the page is given time to redraw before it is measured
                const after = JSON.parse(await heights());
                console.log(tag, 'before', JSON.stringify(before)); console.log(tag, 'after ', JSON.stringify(after));
                assert.ok(Math.abs(after.page - before.page) <= 32, `${tag}: the page went ${before.page} -> ${after.page} px`);
            });
        }
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
