// Automations, the Queue folder, All resources (#29014): two pools share `mini` and one waiting line. The sidebar and the group counts say what the server says: a pool is "2 of 2 in use" (its members' holds), 3 waiting once (not once per pool and member), each waiter is one row, and a long agent name is not cut to an ellipsis. Stubbed /api/resources as the server sends it. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const now = Date.now();
const iso = ms => new Date(now + ms).toISOString();
const LONG = 'Self-Hosted Coral Hub Lead Dev';
const h1 = { id: 1, agent: 'Holder One', task: 7, project: 'alpha', enqueued_at: iso(-900000), granted_at: iso(-800000), lease_until: iso(1500000), resource: 'pool-a' };
const h2 = { id: 2, agent: LONG, task: 8, project: 'alpha', enqueued_at: iso(-900000), granted_at: iso(-700000), lease_until: iso(1400000), resource: 'pool-b' };
const w = (id, agent, resource) => ({ id, agent, project: 'alpha', enqueued_at: iso(-60000 * id), place: id - 2, resource });
const LINE = [w(3, 'Waiter One', 'pool-a'), w(4, 'Waiter Two', 'pool-b'), w(5, 'Waiter Three', 'mini')];
const QUEUE = [
    { name: 'pool-a', slots: 2, held: 2, members: ['mini'], max_lease_seconds: 2700, holders: [], queue: LINE },
    { name: 'pool-b', slots: 2, held: 2, members: ['mini'], max_lease_seconds: 2700, holders: [], queue: LINE },
    { name: 'mini', slots: 2, held: 2, machine: 'Mini', max_lease_seconds: 2700, holders: [h1, h2], queue: LINE },
];
const STUB = `(() => { const real = window.fetch; window.__queueTickMs = 3600000; const body = ${JSON.stringify({ resources: QUEUE })}; window.fetch = (u, o) => /\\/api\\/resources$/.test(String(u)) && (!o || !o.method || o.method === 'GET') ? Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })) : real(u, o); })();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [wd, ht, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const at = `${wd}px: `;
            await Emulation.setDeviceMetricsOverride({ width: wd, height: ht, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`history.pushState(null, '', '/queue'); window.dispatchEvent(new PopStateEvent('popstate')); true`);
            await waitFor(`/Waiter One/.test(document.getElementById('queue-tab-body')?.textContent || '')`, at + 'the table is drawn', 10000);
            const text = await ev(`document.getElementById('queue-tab-body').textContent.replace(/\\s+/g, ' ')`);
            for (const n of ['Waiter One', 'Waiter Two', 'Waiter Three']) assert.equal((text.match(new RegExp(n, 'g')) || []).length, 1, at + n + ' is one row, not one per pool and member: ' + text);
            const groups = await ev(`[...document.querySelectorAll('#queue-tab-body tr.dt-group th')].map(th => th.textContent.trim())`);
            const sum = groups.map(g => +((g.match(/(\d+) waiting/) || [0, 0])[1])).reduce((a, b) => a + b, 0);
            assert.equal(sum, 3, at + 'the groups add up to the 3 who wait, not 9 or 12: ' + JSON.stringify(groups));
            assert.ok(groups.some(g => /^pool-a: 2 of 2 in use/.test(g)), at + 'a pool counts its members holds: ' + JSON.stringify(groups));
            const nav = await ev(`document.body.textContent.replace(/\\s+/g, ' ')`);
            assert.match(nav, /All resources[^A-Za-z]*3 waiting/, at + 'the All badge is 3, not 9');
            assert.doesNotMatch(nav, /All resources[^A-Za-z]*(9|12) waiting/, at + 'not the sum of the shared line');
            const cut = await ev(`(() => { const out = []; const wk = document.createTreeWalker(document.getElementById('queue-tab-body'), NodeFilter.SHOW_TEXT); let n; while ((n = wk.nextNode())) { if (n.nodeValue.includes(${JSON.stringify(LONG)})) { const el = n.parentElement; out.push({ over: el.scrollWidth > el.clientWidth + 1, w: el.clientWidth, t: el.textContent.trim() }); } } return out; })()`);
            assert.ok(cut.length >= 1, at + 'the long agent name is drawn');
            assert.ok(cut.every(c => !c.over && c.t === LONG), at + 'the long agent name is whole, not an ellipsis: ' + JSON.stringify(cut));
            assert.equal(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true, at + 'no sideways scroll');
        }
        console.log('PASS the Queue folder, All resources: pool in use from its members, each waiter once, the long agent name whole');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
