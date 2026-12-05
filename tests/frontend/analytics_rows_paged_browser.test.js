// #24406: By agent and Waste draw the first 50 rows with Show more (300 agents were 5.2k and 11k px of rows), and the Tool and API calls table is read and drawn only when its view opens
// (26.7k nodes were drawn while hidden). 1280 px, stubbed answers, isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { const R = window.fetch; const json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } }));
            window.__callAsks = 0;
            const agents = Array.from({ length: 120 }, (_, i) => ({ agent_name: 'agent-' + String(i).padStart(3, '0'), session_id: 's' + i, board_name: 'team', cost_usd: 120 - i, requests: 10, input_tokens: 5, output_tokens: 5, first_seen: '2026-12-01T00:00:00Z', last_seen: '2026-12-01T01:00:00Z' }));
            const waste = Array.from({ length: 120 }, (_, i) => ({ agent: 'waste-' + String(i).padStart(3, '0'), reread_share: 0.5, cache_expiries: i, idle_compactions: 1 }));
            window.fetch = (u, o) => { const url = String(u && u.url || u);
                if (url.includes('/api/token-usage/summary')) return json({ totals: { input_tokens: 10, output_tokens: 20, cost_usd: 7260, num_requests: 1200 }, by_model: [], by_thinking: [], by_agent_type: [], by_agent: agents });
                if (url.includes('/api/analytics/waste')) return json({ totals: { reread_share: 0.5, cache_expiries: 1, idle_compactions: 1 }, rows: waste });
                if (url.includes('/api/call-metrics/summary')) { window.__callAsks++; return json({ rows: [{ operation: 'Bash', call_type: 'tool', agent_name: 'agent-000', board_name: 'team', calls: 3, errors: 0, avg_duration_ms: 5 }], hours: 24 }); }
                if (url.includes('/api/token-usage/by-team')) return json({ teams: [] });
                if (url.includes('/api/token-usage/by-branch')) return json({ branches: [] });
                if (url.includes('/api/token-usage/timeseries')) return json({ buckets: [] });
                if (url.includes('/api/token-usage/')) return json({});
                return R(u, o); }; return true; })()`);
        await ev(`window.switchNavTab('tokens'); true`);
        const open = key => ev(`import((window.__coralStatic||'/static/')+'analytics_views.js').then(m => m.selectView('${key}')).then(() => true)`);
        // Waste: the first 50 agents, Show more adds 50, the last page ends it
        await waitFor(`document.querySelectorAll('#cost-waste tbody tr[data-key]').length === 50`, 'Waste draws the first 50 agents', 15000);
        assert.match(await ev(`document.querySelector('#cost-waste .dt-foot-text').textContent`), /Showing 50 of 120 agents/);
        await ev(`document.querySelector('#cost-waste .dt-more').click(); true`);
        await waitFor(`document.querySelectorAll('#cost-waste tbody tr[data-key]').length === 100`, 'Show more adds 50 agents', 8000);
        await ev(`document.querySelector('#cost-waste .dt-more').click(); true`);
        await waitFor(`document.querySelectorAll('#cost-waste tbody tr[data-key]').length === 120`, 'the last page', 8000);
        assert.equal(await ev(`!!document.querySelector('#cost-waste .dt-more')`), false, 'no Show more once every agent is drawn');
        // the page's own 15 s refresh keeps the rows Show more added; a new range starts at the first page
        await ev(`import((window.__coralStatic||'/static/')+'cost_dashboard.js').then(m => m._refreshCostDashboard()).then(() => true)`);
        await new Promise(r => setTimeout(r, 1000)); // sleep-ok: proves nothing folds back after the refresh settles; there is no event to wait for
        assert.equal(await ev(`document.querySelectorAll('#cost-waste tbody tr[data-key]').length`), 120, 'a refresh does not fold Waste back to 50');
        await ev(`(() => { const s = document.getElementById('cost-time-range'); s.value = 'week'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await waitFor(`document.querySelectorAll('#cost-waste tbody tr[data-key]').length === 50`, 'a new range starts at the first page', 8000);
        // Tool and API calls: nothing is read or drawn until its view opens
        assert.equal(await ev('window.__callAsks'), 0, 'the calls table is not read while another view is on screen');
        assert.equal(await ev(`document.querySelectorAll('#call-metrics-summary tbody tr').length`), 0, 'and not drawn');
        await open('calls');
        await waitFor(`document.querySelectorAll('#call-metrics-summary tbody tr').length === 1`, 'the calls table draws when its view opens', 8000);
        assert.equal(await ev('window.__callAsks'), 1, 'one read');
        // By agent: the first 50 by cost, Show more adds 50
        await open('agent');
        await waitFor(`document.querySelectorAll('#cost-by-agent tbody tr[data-key]').length === 50`, 'By agent draws the first 50', 15000);
        assert.equal(await ev(`document.querySelector('#cost-by-agent .cost-task-more .cost-note').textContent`), 'Showing 50 of 120 agents');
        assert.match(await ev(`document.querySelector('#cost-by-agent tbody tr[data-key]').textContent`), /agent-000/, 'the dearest agent leads');
        await ev(`document.querySelector('#cost-by-agent .cost-task-more button').click(); true`);
        await waitFor(`document.querySelectorAll('#cost-by-agent tbody tr[data-key]').length === 100`, 'Show more adds 50', 8000);
        await ev(`document.querySelector('#cost-by-agent .cost-task-more button').click(); true`);
        await waitFor(`document.querySelectorAll('#cost-by-agent tbody tr[data-key]').length === 120`, 'the last page', 8000);
        assert.equal(await ev(`!!document.querySelector('#cost-by-agent .cost-task-more button')`), false, 'no Show more once every agent is drawn');
        // a sort starts at the first page again and orders all 120, not the 50 drawn
        await ev(`document.querySelector('#cost-by-agent th[data-key="agent_name"] .dt-sort').click(); true`);
        await waitFor(`document.querySelectorAll('#cost-by-agent tbody tr[data-key]').length === 50`, 'a sort draws the first page', 8000);
        const first = await ev(`document.querySelector('#cost-by-agent tbody tr[data-key]').textContent`);
        await ev(`document.querySelector('#cost-by-agent th[data-key="agent_name"] .dt-sort').click(); true`);
        await waitFor(`/agent-119/.test(document.querySelector('#cost-by-agent tbody tr[data-key]').textContent)`, 'the reverse name sort leads with the last of all 120', 8000);
        assert.match(first, /agent-000/);
        console.log('PASS By agent and Waste draw 50 rows with Show more; the calls table draws when its view opens');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
