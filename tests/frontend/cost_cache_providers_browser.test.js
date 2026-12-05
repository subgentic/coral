// Task #24401: By provider and By model draw cache read and cache write for Codex, Antigravity and Claude alike. Codex's cache write is a real 0 (its CLI reports one), Antigravity's CLI reports none: its cell says "not reported",
// and a model with tokens and no known price says "price unknown", never a spend of $0.00. At 1280 and 390. Stubbed answers; isolated dev server over CDP.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const ROWS = [
    { agent_type: 'claude', model: 'claude-opus-5-5', input_tokens: 10, output_tokens: 5, cache_read_tokens: 700, cache_write_tokens: 300, cost_usd: 2.5, num_requests: 3 },
    { agent_type: 'codex', model: 'gpt-5.4', input_tokens: 100, output_tokens: 5, cache_read_tokens: 900, cache_write_tokens: 0, cost_usd: 1.25, num_requests: 4 },
    { agent_type: 'agy', model: 'gemini-4-neon-high', input_tokens: 100, output_tokens: 5, cache_read_tokens: 5000, cache_write_tokens: 0, cost_usd: 0, num_requests: 5 },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const run = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { const R = window.fetch; const json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })); const rows = ${JSON.stringify(ROWS)};
            window.fetch = (u, o) => { const url = String(u && u.url || u);
                if (url.includes('/api/token-usage/summary')) return json({ totals: { input_tokens: 210, output_tokens: 15, cache_read_tokens: 6600, cache_write_tokens: 300, cost_usd: 3.75, num_requests: 12 }, by_agent_type: rows, by_model: rows, by_thinking: [], by_agent: [], by_agent_name: [] });
                if (url.includes('/api/token-usage/by-team')) return json({ teams: [] });
                if (url.includes('/api/token-usage/by-branch')) return json({ branches: [] });
                if (url.includes('/api/token-usage/timeseries')) return json({ buckets: [] });
                return R(u, o); };
            return true; })()`);
        await ev(`window.switchNavTab('tokens'); true`);
        const cells = (table, type) => ev(`(() => { const t = document.querySelector('#${table} table'); const heads = [...t.querySelectorAll('thead th')].map(h => h.textContent.trim().toLowerCase().replace(/[↕↓↑].*$/, '').replace(/filter_list$/, '')); const row = [...t.querySelectorAll('tbody tr')].find(r => r.textContent.includes(${JSON.stringify(type)})); return Object.fromEntries(heads.map((h, i) => [h, (row.children[i] || {}).textContent?.trim()])); })()`);
        for (const [w, h] of [[1280, 900], [390, 844]]) {
            await run(`${w}: the provider table shows cache for every provider and says what is not reported`, async () => {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
                await waitFor(`!!document.querySelector('#cost-by-provider table tbody tr')`, 'provider rows', 15000);
                if (w >= 1000) {
                    const c = await cells('cost-by-provider', 'codex'), a = await cells('cost-by-provider', 'agy'), l = await cells('cost-by-provider', 'claude');
                    assert.equal(c['cache read'], '900'); assert.equal(c['cache write'], '0');
                    assert.equal(a['cache read'], '5K'); assert.equal(a['cache write'], 'not reported'); assert.equal(a['cost'], 'price unknown');
                    assert.equal(l['cache read'], '700'); assert.equal(l['cache write'], '300');
                    assert.equal(c['new input tokens'], '100');
                } else {
                    const text = await ev(`document.getElementById('cost-by-provider').textContent`);
                    assert.match(text, /price unknown/, text);
                }
            });
        }
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
