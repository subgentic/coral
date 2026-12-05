// #24413: Resources and Spread have separate Queue views; routes survive reload and Back.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

const SPREAD = { boxes: [
    { box: 'epoch-go', slots: 2, held: 1, runs: 14, test_runs: 12, by_kind: { 'go test': 9, 'node (CDP)': 3 } },
    { box: 'mac-heavy', slots: 2, held: 0, runs: 6, test_runs: 4, by_kind: { 'go test': 4 } }],
    boxes_used: 2, long_waits: [], fallbacks: [], setup_faults: 0, accepted_boxes: false, accepted_waits: true, accepted_falls: true, dropped: 0 };

const STUB = `(() => { window.__spreadReads = 0; const real = window.fetch.bind(window);
    const queue = { resources: [{ name: 'mac-heavy', slots: 2, holders: [], queue: [] }] };
    window.fetch = (u, o = {}) => {
        const path = new URL(String(u), location.origin).pathname;
        if (path === '/api/resource-spread') window.__spreadReads++;
        if (path === '/api/resources' || path === '/api/resource-spread') return Promise.resolve(new Response(JSON.stringify(path === '/api/resources' ? queue : ${JSON.stringify(SPREAD)}), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real(u, o);
    };
})();`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [], shot = sceneShots(Page, 'queue-views');
    const searchVisible = () => ev(`[...document.querySelectorAll('#queue-search, .phone-bar-search')].some(e => e.getClientRects().length && !e.closest('[hidden]'))`);
    const bottomNav = async label => assert.deepEqual(await ev(`(() => { const n = document.getElementById('phone-nav'), r = n?.getBoundingClientRect(); return n && getComputedStyle(n).visibility !== 'hidden' && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1 ? [...n.querySelectorAll('.phone-nav-slot')].filter(e => e.getClientRects().length).map(e => e.querySelector('.phone-nav-label').textContent.trim()) : []; })()`), ['Agents', 'Inbox', 'Automations', 'Analytics'], label + ': four bottom tabs visible within the phone viewport');
    const open = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev); await waitFor(`!!document.querySelector('#queue-tab-body .view-list, #queue-tab-body > h2')`, 'Queue drawn', 10000); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            await open('/queue');
            await waitFor(`!!document.querySelector('#queue-tab-body .queue-tab-table')`, 'Resources table', 10000);
            await ev(framesJs(2));
            if (mobile) await bottomNav('Resources');
            await shot(`resources-${w}`);
            const nav = mobile ? '#queue-tab-body > .view-list' : '#queue-nav-list';
            const keys = await ev(`[...document.querySelectorAll('${nav} button[data-key]')].map(b => b.dataset.key)`);
            if (JSON.stringify(keys) !== JSON.stringify(['resources', 'spread', 'merges'])) { problems.push(w + ': three view entries missing: ' + keys); continue; }
            assert.equal(await ev(`document.querySelector('#queue-tab-body > h2').textContent`), 'Resources');
            assert.equal(await searchVisible(), true, w + ': Resources has Search');
            assert.equal(await ev(`window.__spreadReads`), 0, 'Resources does not fetch Spread');
            assert.equal(await ev(`!!document.querySelector('#queue-tab-body .queue-spread')`), false, 'Resources contains only its table');
            await ev(`document.querySelector('${nav} button[data-key="spread"]').click(); true`);
            await waitFor(`!!document.querySelector('#queue-tab-body .queue-spread') && location.pathname + location.search === '/queue?view=spread'`, 'Spread view and route', 10000);
            const t = await ev(`document.querySelector('#queue-tab-body .queue-spread').textContent`);
            assert.match(t, /epoch-go/); assert.match(t, /1 of 2/); assert.match(t, /go test 9, node \(CDP\) 3/);
            assert.match(t, /Not met: Test commands ran on 2 computers/); assert.match(t, /Met: No wait over 5 minutes/);
            assert.equal(await ev(`document.querySelector('#queue-tab-body > h2').textContent`), 'Spread across computers');
            assert.equal(await ev(`!!document.querySelector('#queue-tab-body .queue-tab-table')`), false);
            assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, 'no sideways page scroll');
            await ev(framesJs(2));
            if (mobile) await bottomNav('Spread');
            await shot(`spread-${w}`);
            if (await searchVisible()) problems.push(w + ': Spread has an ineffective Search');
            await Page.reload(); await Page.loadEventFired(); await install(); await coralReady(ev);
            await waitFor(`!!document.querySelector('#queue-tab-body .queue-spread')`, 'reload retains Spread', 10000);
            await ev(framesJs(2));
            if (await searchVisible()) problems.push(w + ': reload shows ineffective Search');
            await ev(`document.querySelector('${nav} button[data-key="resources"]').click(); true`);
            await waitFor(`location.pathname + location.search === '/queue' && !!document.querySelector('#queue-tab-body .queue-tab-table')`, 'Resources selected', 10000);
            await ev(framesJs(2));
            assert.equal(await searchVisible(), true, w + ': Resources restores Search');
            await ev(`history.back(); true`);
            await waitFor(`location.pathname + location.search === '/queue?view=spread' && !!document.querySelector('#queue-tab-body .queue-spread')`, 'Back retains Spread', 10000);
            await ev(framesJs(2));
            if (await searchVisible()) problems.push(w + ': Back to Spread restores ineffective Search');
            if (!mobile) {
                assert.deepEqual(await ev(`[...document.querySelectorAll('#sidebar-rail-queue button')].map(b => b.dataset.key)`), ['resources', 'spread', 'merges']);
                await ev(`document.querySelector('#sidebar-rail-queue button[data-key="resources"]').click(); true`);
                await waitFor(`location.pathname + location.search === '/queue' && !!document.querySelector('#queue-tab-body .queue-tab-table')`, 'rail selects Resources', 10000);
            }
        }
        await open('/queue?view=spread&view=spread');
        await waitFor(`!!document.querySelector('#queue-tab-body .queue-tab-table')`, 'repeated view parameters select Resources', 10000);
        assert.equal(await ev(`document.querySelector('#queue-tab-body > h2').textContent`), 'Resources');
        assert.deepEqual(problems, []);
        console.log('PASS Queue views: separate contents, desktop/phone navigation, rail, reload and Back');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
