// The Queues sidebar's counts match the list (task #24332, beta walk #24298 point 8: "the list count badge says 0 while 3 resources show"; task #24835: each resource is its own
// row in the sidebar, with its waiting count). Three free resources are three rows that wait for nothing, and the one open shows its "All slots free" row; a hold replaces that row
// (no "All slots free" beside a hold); a hold and a waiting entry are a row each, and the resource's sidebar row says 1 waiting. The sidebar at 1280 and the chips at 390 say the same.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const iso = ms => new Date(Date.now() + ms).toISOString();
const free = name => ({ name, slots: 2, machine: 'box', holders: [], queue: [] });
const hold = (id, agent) => ({ id, agent, note: 'go test ./...', task: 7, project: 'p', granted_at: iso(-60000), lease_until: iso(1500000) });
const SCENES = [
    ['three free resources', { resources: [free('scratch-box-a'), free('scratch-box-b'), free('scratch-box-c')] }, 1, 0],
    ['a hold on one', { resources: [{ ...free('scratch-box-a'), holders: [hold(1, 'Frontend Dev')] }, free('scratch-box-b'), free('scratch-box-c')] }, 1, 0],
    ['a hold and a waiting entry', { resources: [{ ...free('scratch-box-a'), slots: 1, holders: [hold(1, 'Frontend Dev')], queue: [{ id: 2, agent: 'QA Engineer', note: 'browser suites', place: 1, enqueued_at: iso(-30000) }] }, free('scratch-box-b'), free('scratch-box-c')] }, 2, 1],
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { window.__q = ${JSON.stringify(SCENES[0][1])}; const R = window.fetch.bind(window);
                window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin); if (url.pathname === '/api/resources' && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(window.__q), { status: 200, headers: { 'Content-Type': 'application/json' } })); return R(u, o); };
                return true; })()`);
            await ev(`window.switchNavTab('queue'); true`);
            const NAV = mobile ? `#queue-tab-body > .view-list button` : `#queue-nav-list button`;
            await waitFor(`!!document.querySelector('${NAV}[data-key="resource:scratch-box-a"]')`, `${w} px: scratch-box-a listed`, 8000);
            await ev(`document.querySelector('${NAV}[data-key="resource:scratch-box-a"]').click(); true`); // its own view: /queue opens All resources (task #24936)
            for (const [what, q, want, waiting] of SCENES) {
                await ev(`(async () => { window.__q = ${JSON.stringify(q)}; const m = await import((window.__coralStatic || '/static/') + 'automations_queue.js'); await m.refreshQueue(); return true; })()`);
                const ROWS = `#queue-tab-body :is(tr[data-key], .dt-mail-row)`;
                await waitFor(`document.querySelectorAll('${ROWS}').length === ${want}`, `${w} px, ${what}: ${want} rows`, 8000).catch(e => problems.push(e.message.slice(0, 200)));
                await ev(framesJs(2));
                const g = await ev(`(() => { const items = [...document.querySelectorAll('${NAV}')].filter(x => /^resource:./.test(x.dataset.key)), b = items.find(x => x.dataset.key === 'resource:scratch-box-a'); const rows = [...document.querySelectorAll('${ROWS}')];
                    return { items: items.length, label: b ? b.getAttribute('aria-label') : null, pill: b?.querySelector('.view-list-count')?.textContent || '', current: b?.getAttribute('aria-current') === 'true', rows: rows.length, waitingRows: rows.filter(r => /QA Engineer/.test(r.textContent)).length, freeBesideHold: rows.some(r => /All slots free|all slots free/.test(r.textContent) && /scratch-box-a/.test(r.textContent)) }; })()`);
                const want_label = `scratch-box-a, ${q.resources[0].slots === 1 ? '1 slot' : '2 slots'}${waiting ? `, ${waiting} waiting` : ''}`;
                if (g.items !== 3 || g.label !== want_label || g.pill !== (waiting ? `${waiting} waiting` : '') || !g.current || g.rows !== want || g.waitingRows !== waiting) problems.push(`${w} px, ${what}: want 3 resources, scratch-box-a open and named ${JSON.stringify(want_label)}, ${want} rows (${waiting} waiting): ${JSON.stringify(g)}`);
                if (what !== 'three free resources' && g.freeBesideHold) problems.push(`${w} px, ${what}: scratch-box-a says All slots free beside its hold`);
            }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], problems.join('\n'));
    console.log('PASS queue_count: each resource\'s sidebar row says its waiting count, matching the rows (3 free, a hold, a hold and a waiting entry) at 1280 and 390; no All slots free beside a hold');
})().catch(e => { console.error(e); process.exitCode = 1; });
