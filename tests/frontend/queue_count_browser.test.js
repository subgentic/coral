// The Queue tab's Resources count matches its list (task #24332, beta walk #24298 point 8: "the list count badge says 0 while 3 resources show"). The count left out a
// resource with nobody on it, though the list shows it as a row ("All slots free"). Three free resources count 3; a hold on one replaces its free row (no "All slots free"
// beside a hold) and the count still matches; a hold and a waiting entry are a row each. The sidebar item at 1280 and the views strip at 390 say the same number.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const iso = ms => new Date(Date.now() + ms).toISOString();
const free = name => ({ name, slots: 2, machine: 'box', holders: [], queue: [] });
const hold = (id, agent) => ({ id, agent, note: 'go test ./...', task: 7, project: 'p', granted_at: iso(-60000), lease_until: iso(1500000) });
const SCENES = [
    ['three free resources', { resources: [free('scratch-box-a'), free('scratch-box-b'), free('scratch-box-c')] }, 3],
    ['a hold on one', { resources: [{ ...free('scratch-box-a'), holders: [hold(1, 'Frontend Dev')] }, free('scratch-box-b'), free('scratch-box-c')] }, 3],
    ['a hold and a waiting entry', { resources: [{ ...free('scratch-box-a'), slots: 1, holders: [hold(1, 'Frontend Dev')], queue: [{ id: 2, agent: 'QA Engineer', note: 'browser suites', place: 1, enqueued_at: iso(-30000) }] }, free('scratch-box-b'), free('scratch-box-c')] }, 4],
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
            for (const [what, q, want] of SCENES) {
                await ev(`(async () => { window.__q = ${JSON.stringify(q)}; const m = await import((window.__coralStatic || '/static/') + 'automations_queue.js'); await m.refreshQueue(); return true; })()`);
                const ROWS = `#queue-tab-body :is(tr[data-key], .dt-mail-row)`;
                await waitFor(`document.querySelectorAll('${ROWS}').length === ${want}`, `${w} px, ${what}: ${want} rows`, 8000).catch(e => problems.push(e.message.slice(0, 200)));
                await ev(framesJs(2));
                const g = await ev(`(() => { const b = [...document.querySelectorAll('${NAV}')].find(x => /Resources/.test(x.textContent)); const rows = [...document.querySelectorAll('${ROWS}')];
                    return { label: b ? b.getAttribute('aria-label') : null, rows: rows.length, freeBesideHold: rows.some(r => /All slots free|all slots free/.test(r.textContent) && /scratch-box-a/.test(r.textContent)) && ${want !== 3 || what !== 'three free resources'} }; })()`);
                const n = g.label && /, (\d+)$/.test(g.label) ? Number(g.label.match(/, (\d+)$/)[1]) : null;
                if (n !== g.rows || g.rows !== want) problems.push(`${w} px, ${what}: the Resources count is ${n} (${JSON.stringify(g.label)}) with ${g.rows} rows in the list (want ${want})`);
                if (what !== 'three free resources' && g.freeBesideHold) problems.push(`${w} px, ${what}: scratch-box-a says All slots free beside its hold`);
            }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], problems.join('\n'));
    console.log('PASS queue_count: the Resources count matches the rows (3 free, a hold, a hold and a waiting entry) at 1280 and 390; no All slots free beside a hold');
})().catch(e => { console.error(e); process.exitCode = 1; });
