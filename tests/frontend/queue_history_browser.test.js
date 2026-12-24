// Task #29058 (Operator): the Queues tab has a History tab beside Slots and line, with the runs that ended (GET /api/resources/history, task #29057). All resources lists every run; a resource or pool lists
// its own (the request names it); an empty history says so. The module loads and the runs are read only when the tab is picked and by Refresh, never on a timer. Stubbed reads, no live queue.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const STUB = `(() => { window.__histReads = []; window.__histEmpty = false; const real = window.fetch.bind(window);
    const queue = { resources: [{ name: 'mac-heavy', slots: 2, holders: [], queue: [] }, { name: 'heavy', slots: 3, members: ['mac-heavy', 'mini'], holders: [], queue: [] }] };
    const at = m => new Date(Date.now() - m * 60000).toISOString();
    const RUNS = [
        { ended_at: at(2), kind: 'released', why: 'idle', resource: 'heavy', member: 'mini', agent: 'Backend Dev', task_id: 12, wait_ms: 65000, hold_ms: 540000, renews: 1 },
        { ended_at: at(9), kind: 'expired', why: 'lease ran out', resource: 'mac-heavy', agent: 'QA Engineer', task_id: 13, wait_ms: 0, hold_ms: 1800000, renews: 3 },
        { ended_at: at(30), kind: 'kicked', why: 'kicked by the Operator', resource: 'heavy', member: 'mac-heavy', agent: 'Frontend Dev 2', wait_ms: 4000, hold_ms: 120000, renews: 0 },
        { ended_at: at(50), kind: 'gone', why: 'run ended', resource: 'mac-heavy', agent: 'DevOps', task_id: 7, wait_ms: 1000, hold_ms: 30000, renews: 0 }];
    window.fetch = (u, o = {}) => {
        const url = new URL(String(u), location.origin);
        if (url.pathname === '/api/resources' && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(queue), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        if (url.pathname === '/api/resources/history') {
            window.__histReads.push(url.search);
            const want = url.searchParams.get('resource'), runs = window.__histEmpty ? [] : RUNS.filter(r => !want || r.resource === want || r.member === want);
            return Promise.resolve(new Response(JSON.stringify({ queue: true, history: true, runs }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return real(u, o);
    };
})();`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const open = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev); await waitFor(`!!document.querySelector('#queue-tab-body h2')`, 'Queues drawn', 10000); };
    const tabs = () => ev(`[...document.querySelectorAll('#queue-tab-body .queue-res-tabs [role="tab"]')].map(b => b.textContent)`);
    const reads = () => ev(`window.__histReads`);
    const cells = () => ev(`[...document.querySelectorAll('#queue-tab-body .queue-history tbody tr')].map(r => [...r.querySelectorAll('td')].map(c => c.textContent.trim()))`);
    const heads = () => ev(`[...document.querySelectorAll('#queue-tab-body .queue-history thead th')].map(c => c.textContent.trim())`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        // All resources: the tab is there, nothing is read until it is picked
        await open('/queue');
        await waitFor(`!!document.querySelector('#queue-tab-body .queue-tab-table')`, 'All resources', 10000);
        assert.deepEqual(await tabs(), ['Slots and line', 'History'], 'All resources: Slots and line, History (Spread is a pool\'s report)');
        await ev(framesJs(2));
        assert.deepEqual(await reads(), [], 'the history is not read before its tab is picked');
        await ev(`document.getElementById('queue-res-tab-history').click(); true`);
        await waitFor(`document.querySelectorAll('#queue-tab-body .queue-history tbody tr').length === 4`, 'four runs', 10000);
        assert.equal(await ev(`location.search`), '?tab=history', 'the tab is in the address');
        assert.deepEqual(await reads(), ['?limit=100'], 'one read, every resource');
        const h = await heads();
        assert.deepEqual(h, ['Time', 'Agent', 'Resource', 'Member', 'Task', 'Waited', 'Held', 'Outcome']);
        const rows = await cells();
        assert.deepEqual(rows.map(r => r[1]), ['Backend Dev', 'QA Engineer', 'Frontend Dev 2', 'DevOps'], 'newest first, as the server sent them');
        assert.deepEqual(rows[0].slice(2, 8), ['heavy', 'mini', '#12', '1 min', '9 min', 'Released']);
        assert.deepEqual(rows.map(r => r[7]), ['Released', 'Lease expired', 'Kicked', 'Call ended'], 'how each run ended');
        assert.equal(rows[1][3], '—', 'a run on a plain resource has no member');
        assert.equal(rows[2][4], '—', 'a run with no task says so');
        assert.equal(await ev(`document.querySelector('#queue-tab-body .queue-hist-why').title`), 'idle', 'the queue\'s own reason is the pill\'s title');
        assert.equal(await ev(`[...document.querySelectorAll('#queue-search, .phone-bar-search')].some(e => e.getClientRects().length && !e.closest('[hidden]'))`), false, 'History has no search');
        // Refresh reads again; nothing else does
        await ev(`document.getElementById('queue-history-refresh').click(); true`);
        await waitFor(`window.__histReads.length === 2 && !document.getElementById('queue-history-refresh').disabled`, 'Refresh reads again', 10000);
        await new Promise(r => setTimeout(r, 100));
        assert.equal((await reads()).length, 2, 'no timer reads it');
        // a pool: its own runs, and the request names it
        await ev(`document.querySelector('#queue-nav-list .view-list-fold[data-fold-key="heavy"]')?.click(); true`);
        await ev(`document.querySelector('#queue-nav-list button[data-key="resource:heavy"]').click(); true`);
        await waitFor(`location.search === '?resource=heavy' && document.querySelector('#queue-tab-body h2').textContent === 'heavy'`, 'the pool', 10000);
        assert.deepEqual(await tabs(), ['Slots and line', 'History', 'Spread across computers']);
        await ev(`document.getElementById('queue-res-tab-history').click(); true`);
        await waitFor(`location.search === '?resource=heavy&tab=history' && document.querySelectorAll('#queue-tab-body .queue-history tbody tr').length === 2`, 'the pool\'s two runs', 10000);
        assert.equal((await reads()).at(-1), '?limit=100&resource=heavy', 'the pool is named in the request');
        assert.equal(await ev(`document.querySelector('#queue-tab-body .queue-history h3').textContent`), 'Recent runs on heavy');
        assert.deepEqual((await heads()).slice(2, 4), ['Resource', 'Member'], 'a pool lists the computer each run went to');
        // a plain resource has no Member column
        await ev(`document.querySelector('#queue-nav-list button[data-key="resource:mac-heavy/heavy"]').click(); true`);
        await waitFor(`location.search === '?resource=mac-heavy'`, 'mac-heavy', 10000);
        await ev(`document.getElementById('queue-res-tab-history').click(); true`);
        await waitFor(`document.querySelectorAll('#queue-tab-body .queue-history tbody tr').length === 3 && (window.__histReads.at(-1) || '').endsWith('resource=mac-heavy')`, 'its three runs (the two on it, and the one kicked on it as a pool member)', 10000);
        // empty
        await ev(`window.__histEmpty = true; document.getElementById('queue-history-refresh').click(); true`);
        await waitFor(`!!document.querySelector('#queue-tab-body .queue-history .empty-state') && !document.querySelector('#queue-tab-body .queue-history table')`, 'the empty state', 10000);
        assert.match(await ev(`document.querySelector('#queue-tab-body .queue-history .empty-state').textContent`), /No run on mac-heavy has ended yet\./);
        // an address opens it, after a reload
        await open('/queue?resource=heavy&tab=history');
        await waitFor(`!!document.querySelector('#queue-tab-body .queue-history') && document.querySelector('#queue-tab-body .queue-res-tabs [aria-selected="true"]').textContent === 'History'`, 'History from its address', 10000);
        // back to Slots and line
        await ev(`document.getElementById('queue-res-tab-slots').click(); true`);
        await waitFor(`location.search === '?resource=heavy' && !document.querySelector('#queue-tab-body .queue-history')`, 'Slots and line again', 10000);
        console.log('PASS Queues History: All resources and a pool or resource listed, the request names the resource, empty state, address, read only on pick and Refresh');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
