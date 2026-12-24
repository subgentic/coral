// A failed summary read is not a total of nothing (task #24325): Total cost and its token figures read a dash with one line saying the totals could not be loaded, never $0.00 beside Today and This month; the next good read puts the figures back and removes the line.
// Stubbed answers; isolated dev server over CDP.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const run = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { window.__fail = true; const R = window.fetch; const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
            window.fetch = (u, o) => { const url = String(u && u.url || u);
                if (url.includes('/api/token-usage/summary')) return window.__fail ? json({ error: 'boom' }, 500) : json({ totals: { input_tokens: 300, output_tokens: 30, cost_usd: 2.14, num_requests: 3 }, by_model: [], by_thinking: [], by_agent_type: [], by_agent: [], by_agent_name: [] });
                if (url.includes('/api/token-usage/by-team')) return window.__failParts ? json({ error: 'boom' }, 500) : json({ teams: [{ board_name: 'stale-team', num_agents: 1, cost_usd: 2.14 }] });
                if (url.includes('/api/token-usage/by-branch')) return window.__failParts ? json({ error: 'boom' }, 500) : json({ branches: [{ branch: 'stale-branch', num_agents: 1, cost_usd: 2.14 }] });
                if (url.includes('/api/token-usage/timeseries')) return window.__failParts ? json({ error: 'boom' }, 500) : json({ buckets: [] });
                return R(u, o); };
            return true; })()`);
        await ev(`window.switchNavTab('tokens'); true`);
        await run('a failed summary shows dashes and a line, not $0.00', async () => {
            await waitFor(`!!document.getElementById('cost-totals-failed')`, 'the failure line', 15000);
            assert.match(await ev(`document.getElementById('cost-totals-failed').textContent`), /Could not load the totals/);
            for (const id of ['cost-total-cost', 'cost-input-tokens', 'cost-total-requests']) assert.equal(await ev(`document.getElementById('${id}').textContent`), '—', id);
        });
        await run('the next good read puts the figures back and removes the line', async () => {
            await ev(`window.__fail = false; const s = document.getElementById('cost-time-range'); s.value = s.value === 'week' ? 'day' : 'week'; s.dispatchEvent(new Event('change', { bubbles: true })); true`);
            await waitFor(`/\\$2\\.14/.test(document.getElementById('cost-total-cost')?.textContent || '')`, 'the total', 15000);
            assert.equal(await ev(`!!document.getElementById('cost-totals-failed')`), false);
            assert.equal(await ev(`document.getElementById('cost-input-tokens').textContent`), '300');
        });
        await run("a failed team, branch or time read does not leave the last range's figures under the new one (task #28945)", async () => {
            const text = id => ev(`document.getElementById('${id}').textContent`);
            await waitFor(`/stale-team/.test(document.getElementById('cost-by-team').textContent) && /stale-branch/.test(document.getElementById('cost-by-branch').textContent)`, 'the good tables', 15000);
            await ev(`(() => { window.__failParts = true; const s = document.getElementById('cost-time-range'); s.value = s.value === 'week' ? 'day' : 'week'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`/Could not load the spend by branch/.test(document.getElementById('cost-by-branch').textContent)`, 'the branch failure line', 15000);
            assert.match(await text('cost-by-team'), /Could not load the spend by team/);
            assert.match(await text('cost-spend-chart'), /Could not load the spend over time/);
            assert.doesNotMatch(await text('cost-by-team'), /stale-team/);
            assert.doesNotMatch(await text('cost-by-branch'), /stale-branch/);
        });
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
