// The Analytics By agent and Efficiency tables, cell by cell against the JSON of their routes (#9516, #9511 part 2): every figure is the route's number in the one Analytics format (K, M and B with no space, one decimal at
// most and no trailing zero; durations as 38 s, 2 min, 1 h 02 min; cost in cents, "<$0.01" under a cent, $0.00 for a zero, "—" for none), a count is whole, a share is a rounded percent, an empty cell is "—". The routes are stubbed
// with fixed JSON that has the edges (999 and 1,000, 999,949 and 999,960, a zero, a null, a low sample). 1280 px. Drives Chrome over CDP.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const DESKTOP_WIDTH = 1600; // 1560 left Linux Chrome 1 px short of all twelve By agent columns (its text measures a hair wider than the Mac's): Folder dropped on epoch (#26233)
const { coralReady } = require('./helpers/wait');

const AGENTS = [
    { session_id: 's1', agent_name: 'Backend Dev', board_name: 'team-x', folder: 'coral', working_dir: '/w/coral', requests: 1234, input_tokens: 1234567, output_tokens: 999, cache_read_tokens: 999400, cache_write_tokens: 0, cost_usd: 12.345, first_seen: '2026-10-20T10:00:00Z', last_seen: '2026-10-20T12:05:00Z', stopped_at: '2026-10-20T12:05:00Z' },
    { session_id: 's2', agent_name: 'Idle Agent', board_name: '', folder: '', working_dir: '', requests: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0, first_seen: '2026-10-21T10:00:00Z', last_seen: '2026-10-21T10:00:38Z', stopped_at: '2026-10-21T10:00:38Z' },
    { session_id: 's3', agent_name: 'Tiny', board_name: 'team-x', folder: 'docs', working_dir: '/w/docs', requests: 3, input_tokens: 1000, output_tokens: 1049, cache_read_tokens: 999949, cache_write_tokens: 999950, cost_usd: 0.004, first_seen: '2026-10-22T10:00:00Z', last_seen: '2026-10-22T10:02:00Z', stopped_at: '2026-10-22T10:02:00Z' },
];
const TPC = { metric: 'tokens_per_commit', range: '24h', min_sample: 10, total: { n: 76 }, average: { value: 300000, usual: 310000 }, groups: [
    { key: 'haiku', label: 'claude-haiku-5-5', value: 141000, n: 51, tokens: 7191000, cost_usd_per_unit: 0.42 },
    { key: 'opus', label: 'claude-opus-5-5', value: 516700, n: 12, tokens: 6200400, cost_usd_per_unit: 12.3456 },
    { key: 'gpt', label: 'gpt-5', value: 999960, n: 10, tokens: 999, cost_usd_per_unit: 0.004 },
    { key: 'none', label: 'no-commits', value: null, n: 0, tokens: 1500 },
    { key: 'few', label: 'three-commits', value: 1049, n: 3, tokens: 3147, cost_usd_per_unit: 0, low_sample: true }] };
const TT = { metric: 'task_time', range: '24h', min_sample: 10, total: { n: 150 }, average: { value: 1080, usual: 1000 }, groups: [
    { key: 'low', label: 'Low', value: 38, n: 57, sent_back_share: 0.285, cost_usd_per_unit: 1.4 },
    { key: 'high', label: 'High', value: 125, n: 88, sent_back_share: 0, cost_usd_per_unit: 0 },
    { key: 'max', label: 'Max', value: 3725, n: 5, sent_back_share: 1, cost_usd_per_unit: 9.999 }] };
const STUB = `(() => { const R = window.fetch; const json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } }));
    window.fetch = (u, o) => { const url = String(u && u.url || u), p = new URL(url, location.origin);
        if (p.pathname === '/api/analytics/efficiency') return json(p.searchParams.get('metric') === 'task_time' ? ${JSON.stringify(TT)} : ${JSON.stringify(TPC)});
        if (url.includes('/api/token-usage/summary')) return json({ totals: { input_tokens: 1, output_tokens: 1, cost_usd: 1 }, by_model: [], by_thinking: [], by_agent_type: [], by_agent: ${JSON.stringify(AGENTS)} });
        if (url.includes('/api/token-usage/timeseries')) return json({ buckets: [{ bucket: '2026-10-20T00:00:00Z', cost_usd: 1, cumulative_cost: 1 }, { bucket: '2026-10-21T00:00:00Z', cost_usd: 3, cumulative_cost: 4 }] });
        if (url.includes('/api/token-usage/by-team')) return json({ teams: [] });
        if (url.includes('/api/token-usage/by-branch')) return json({ branches: [] });
        if (url.includes('/api/token-usage/')) return json({});
        return R(u, o); }; })();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const dump = {};
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); await new Promise(r => setTimeout(r, 400)); /* sleep-ok: a screenshot waits out transitions */ fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        await Emulation.setDeviceMetricsOverride({ width: DESKTOP_WIDTH, height: 900, deviceScaleFactor: 1, mobile: false }); // 1600 (1560 left Linux Chrome 1 px short of all twelve columns: its text measures a hair wider than the Mac's, so Folder dropped on epoch, #26233; was 1440 until the head "New input tokens", #19227): the By agent table's columns fit its panel (all twelve since the table is bare in its card, task #24410) (a narrower one hides its last columns before it scrolls, #11943)
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`try { for (const k of Object.keys(localStorage)) if (k.includes('coral-eff-group')) localStorage.removeItem(k); } catch {} window.switchNavTab('tokens'); true`);
        await waitFor(`!!document.querySelector('#cost-group-bar .eff-seg-btn')`, 'the Analytics page', 10000);
        // A table lays its columns out in its first layout pass (data_table.js applyWidths, from a ResizeObserver): until then every column is in it (the By agent table has 12, the Cache read and Cache write ones drop only then; #12764's probe
        // saw 12 for one frame at 1068 px, then 10), and a read that lands between the rows being added and that pass sees the undropped table. The page never paints that state. `dt-sized` is set when a layout pass has finished.
        const settled = sel => waitFor(`!!document.querySelector(${JSON.stringify(sel + ' .dt-box.dt-sized')})`, `the ${sel} table laid out`, 8000);
        const table = async sel => { await settled(sel); return tableRead(sel); };
        const tableRead = sel => ev(`(() => { const t = document.querySelector(${JSON.stringify(sel)} + ' table'); if (!t) return null; const vis = e => e.getClientRects().length > 0; const heads = [...t.querySelectorAll('thead th')].filter(vis).map(h => h.textContent.replace(/[\\u2195\\u2191\\u2193]/g, '').trim());
            const keys = [...t.querySelectorAll('thead th')].map((h, i) => [i, vis(h), h.textContent.replace(/[\\u2195\\u2191\\u2193]/g, '').trim()]).filter(x => x[1]);
            return { heads, rows: [...t.querySelectorAll('tbody tr')].filter(vis).map(r => keys.map(([i]) => (r.children[i] ? r.children[i].textContent.replace(/\\s+/g, ' ').trim() : ''))) }; })()`);
        // the burn rate is the total over the hours of the range chosen (#19191), and the hover says the arithmetic: 4 dollars over 24 hours
        await waitFor(`document.getElementById('cost-burn-rate').textContent.trim() === '$0.17/hr'`, 'the burn rate', 8000);
        assert.equal(await ev(`document.getElementById('cost-burn-rate').title`), '$4.00 over the 24 hours of this range', 'the hover says what it divided');
        // A single bucket keeps main's short-data 'so far' rule; a range with at least an hour of data divides by the selected hours.
        const burn = await ev(`import((window.__coralStatic || '/static/') + 'cost_dashboard.js').then(m => { const el = document.getElementById('cost-burn-rate'), keep = [el.textContent, el.title]; m._renderBurnRate([{ bucket: new Date().toISOString(), cumulative_cost: 1.13 }], 24); const out = el.textContent; m._renderBurnRate([{ bucket: new Date().toISOString(), cumulative_cost: 1.13 }], 1); const hour = el.textContent; [el.textContent, el.title] = keep; m._renderBurnRate([{ bucket: '2026-10-20T00:00:00Z', cumulative_cost: 0 }, { bucket: '2026-10-20T02:00:00Z', cumulative_cost: 1.13 }], 24); const range = el.textContent; [el.textContent, el.title] = keep; return { out, hour, range }; })`);
        assert.deepEqual(burn, { out: '$1.13 so far', hour: '$1.13 so far', range: '$0.05/hr' }, 'short data keeps so far; longer data uses hours in the selected range: ' + JSON.stringify(burn));
        // Input beside Cache read reads wrong at 154 against 4.2M (walk 78, #19192): the card says its input is the fresh kind, and each card's explanation says where the cached kind is counted. Since task #24410
        // the explanation is behind the (i) icon after the card's label (it was the label's hover title): the icon opens the one info modal with that text
        const info = async (id, key) => { await ev(`(() => { document.querySelector('.ainfo-modal .ainfo-x')?.click(); document.getElementById(${JSON.stringify(id)}).closest('.cost-card').querySelector('.ainfo-btn[data-info-static=${JSON.stringify(key)}]').click(); return true; })()`);
            await waitFor(`!!document.querySelector('.ainfo-modal .ainfo-body') && document.querySelector('.ainfo-modal h3').textContent.trim() === ${JSON.stringify(key)}`, `the ${key} info modal`, 8000);
            const text = await ev(`document.querySelector('.ainfo-modal .ainfo-body').textContent.trim()`);
            await ev(`document.querySelector('.ainfo-modal .ainfo-x').click(); true`); return text; };
        const cards = await ev(`(() => { const lab = id => document.getElementById(id).closest('.cost-card').querySelector('.cost-card-label'); const a = lab('cost-input-tokens'), b = lab('cost-cache-read'); return { input: a.textContent.trim(), inputTitle: a.title, cacheTitle: b.title }; })()`);
        assert.equal(cards.input, 'New input tokens', 'the input card says it is the new kind: ' + JSON.stringify(cards));
        assert.deepEqual([cards.inputTitle, cards.cacheTitle], ['', ''], 'the labels carry no hover title: the explanation is behind the (i) icon (task #24410): ' + JSON.stringify(cards));
        const said = { input: await info('cost-input-tokens', 'New input tokens'), cache: await info('cost-cache-read', 'Cache read') };
        assert.ok(/Cache read/.test(said.input) && /not part of New input tokens/.test(said.cache), 'the info modals say cached reads are counted apart: ' + JSON.stringify(said));
        // By agent: Overview, Group by Agent
        await ev(`[...document.querySelectorAll('#cost-group-bar .eff-seg-btn')].find(b => b.textContent === 'Agent').click(); true`);
        await waitFor(`!!document.querySelector('#cost-by-agent table tbody tr')`, 'the By agent rows', 8000);
        dump.agent = await table('#cost-by-agent'); await shot('tables-by-agent');
        // Tokens per commit by Model
        await ev(`document.querySelector('#cost-nav-list .row-btn[data-view="per-commit"]').click(); true`);
        await waitFor(`!!document.querySelector('#cost-spend-section .eff-seg-btn[data-group="model"]')`, 'the Group by switch', 8000);
        await ev(`document.querySelector('#cost-spend-section .eff-seg-btn[data-group="model"]').click(); true`); // the page starts on All (#10482): the by-model table is a choice
        await waitFor(`document.querySelectorAll('#cost-eff-per-commit tbody tr').length === 5`, 'the Tokens per commit rows', 10000);
        dump.tpc = await table('#cost-eff-per-commit'); await shot('tables-tokens-per-commit');
        // Task time by Thinking level
        await ev(`document.querySelector('#cost-nav-list .row-btn[data-view="task-time"]').click(); true`);
        await ev(`(() => { const sec = document.getElementById('cost-task-time-section'); const b = [...sec.querySelectorAll('.eff-seg-btn')].find(x => x.textContent === 'Thinking level'); if (b) b.click(); return true; })()`);
        await waitFor(`document.querySelectorAll('#cost-eff-task-time tbody tr').length === 3`, 'the Task time rows', 10000);
        dump.tt = await table('#cost-eff-task-time'); await shot('tables-task-time');
        const noIcon = heads => heads.map(h => h.replace(/filter_list$/, ''));
        // By agent: the route's rows in cost order; every cell as the route's number reads in the one Analytics format
        assert.deepEqual(noIcon(dump.agent.heads), ['Agent', 'Cost', 'Team', 'Folder', 'Launched', 'Duration', 'Requests', 'New input tokens', 'Output', 'Cache read', 'Cache write', 'Details'], 'By agent: the columns a desktop draws (at 1560 px the bare table in its card, task #24410, has room for Cache read and Cache write too)');
        const strip = rows => rows.map(r => r.map((c, i) => (i === 4 ? (/^[A-Z][a-z]{2} \d+, 2026 \d\d:\d\d:\d\d [AP]M$/.test(c) ? 'time' : c) : c)));
        assert.deepEqual(strip(dump.agent.rows), [
            ['Backend Dev', '$12.35', 'team-x', 'coral', 'time', '2 h 05 min', '1234', '1.2M', '999', '999.4K', '0', 'Charts'],
            ['Tiny', '$0.0040', 'team-x', 'docs', 'time', '2 min', '3', '1K', '1K', '999.9K', '1M', 'Charts'],
            ['Idle Agent', '$0.00', '—', '—', 'time', '38 s', '0', '0', '0', '0', '0', 'Charts']], 'By agent: cost (cents; four places under a cent; $0.00), tokens (1,234,567 is 1.2M, 999 is 999, 1,000 and 1,049 are 1K, 999,949 is 999.9K and 999,950 is 1M), whole counts, durations, and an empty team or folder is a dash');
        // Tokens per commit by model
        assert.deepEqual(dump.tpc.heads, ['Model', 'Tokens per commit', 'vs average', 'Commits', 'Tokens', 'Cost per commit'], 'Tokens per commit: the columns');
        assert.deepEqual(dump.tpc.rows, [
            ['claude-haiku-5-5most efficient', '141K', '-53%', '51', '7.2M', '$0.42'],
            ['claude-opus-5-5', '516.7K', '+72%', '12', '6.2M', '$12.35'],
            ['gpt-5', '1M', '+233%', '10', '999', '<$0.01'],
            ['three-commitsfew', '1K', '-100%', '3', '3.1K', '$0.00'],
            ['no-commitsno data', '—', '—', '0', '1.5K', '—']], 'Tokens per commit: each figure is the route\'s in the one format (999,960 is 1M), the percent against the average of 300K, cents, "<$0.01", $0.00 for a zero and a dash for none');
        // Task time by thinking level
        assert.deepEqual(dump.tt.heads, ['Thinking level', 'Median time', 'vs median', 'Tasks', 'Sent back', 'Cost per task'], 'Task time: the columns');
        assert.deepEqual(dump.tt.rows, [
            ['Lowfastest', '38 s', '-96%', '57', '29%', '$1.40'],
            ['High', '2 min', '-88%', '88', '0%', '$0.00'],
            ['Maxfew', '1 h 02 min', '+245%', '5', '100%', '$10.00']], 'Task time: 38 s, 2 min, 1 h 02 min; a share of 0.285 is 29% (halves up, not the float 28%); cost to the cent');
        console.log('analytics_tables_vs_routes: ok');
        process.exit(0);
    } catch (e) { console.error(e); process.exit(1); }
})();
