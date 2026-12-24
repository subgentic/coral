// #24413, task #24835 (spec #24830 slice 1, mock 1): the Queues sidebar has a Resources section (each resource) and a Deploys section (each merge queue); Spread across computers is a tab inside a
// resource's view, not a sidebar entry. Addresses survive reload and Back, and the old ones still open: /queue?view=spread is the first pool's Spread tab, /queue?view=merges the Deploys view. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

const SPREAD = { boxes: [
    { box: 'epoch-go', slots: 2, held: 1, runs: 14, test_runs: 12, by_kind: { 'go test': 9, 'node (CDP)': 3 } },
    { box: 'mac-heavy', slots: 2, held: 0, runs: 6, test_runs: 4, by_kind: { 'go test': 4 } }],
    boxes_used: 2, long_waits: [], fallbacks: [], setup_faults: 0, accepted_boxes: false, accepted_waits: true, accepted_falls: true, dropped: 0 };
const MERGES = { queue: { id: 1, name: 'sample main', repository: { branch: 'main', available: true }, definition: {} }, queues: [{ id: 1, name: 'sample main' }], rows: [], releases: [] };

const STUB = `(() => { window.__spreadReads = 0; const real = window.fetch.bind(window);
    const queue = { resources: [{ name: 'mac-heavy', slots: 2, description: 'The Mac: browser suites and stress.', holders: [], queue: [] }, { name: 'heavy', slots: 3, members: ['mac-heavy', 'mini'], description: 'Heavy runs: browser suites and go test. A run goes to the first computer with a free slot.', holders: [{ id: 1, agent: 'Backend Dev', task: 12, project: 'web', note: 'go test ./...', member: 'mini', machine: 'mini', enqueued_at: new Date(Date.now() - 600000).toISOString(), granted_at: new Date(Date.now() - 540000).toISOString(), lease_until: new Date(Date.now() + 1320000).toISOString() }], queue: [{ id: 2, agent: 'QA Engineer', task: 13, project: 'web', note: 'browser suites', place: 1, enqueued_at: new Date(Date.now() - 180000).toISOString() }] }] };
    const answers = { '/api/resources': queue, '/api/resource-spread': ${JSON.stringify(SPREAD)}, '/api/merges/queues': { queues: [{ id: 1, name: 'sample main' }] }, '/api/merges': ${JSON.stringify(MERGES)} };
    window.fetch = (u, o = {}) => {
        const path = new URL(String(u), location.origin).pathname;
        if (path === '/api/resource-spread') window.__spreadReads++;
        if (answers[path] && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real(u, o);
    };
})();`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [], shot = sceneShots(Page, 'queue-views');
    const here = () => ev(`location.pathname + location.search`);
    const searchVisible = () => ev(`[...document.querySelectorAll('#queue-search, .phone-bar-search')].some(e => e.getClientRects().length && !e.closest('[hidden]'))`);
    const bottomNav = async label => assert.deepEqual(await ev(`(() => { const n = document.getElementById('phone-nav'), r = n?.getBoundingClientRect(); return n && getComputedStyle(n).visibility !== 'hidden' && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1 ? [...n.querySelectorAll('.phone-nav-slot')].filter(e => e.getClientRects().length).map(e => e.querySelector('.phone-nav-label').textContent.trim()) : []; })()`), ['Teams', 'Inbox', 'Automations', 'Analytics'], label + ': four bottom tabs visible within the phone viewport');
    const open = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev); await waitFor(`!!document.querySelector('#queue-tab-body h2')`, 'Queues drawn', 10000); };
    const title = () => ev(`document.querySelector('#queue-tab-body h2').firstChild.textContent`);
    const tab = () => ev(`document.querySelector('#queue-tab-body .queue-res-tabs [aria-selected="true"]')?.textContent || ''`);
    const KEYS = ['resource:', 'resource:heavy', 'deploy:1']; // All resources first (task #24936); mac-heavy is folded under its pool (task #24956)
    const RAIL = ['resource:', 'resource:mac-heavy', 'resource:heavy', 'deploy:1']; // the collapsed rail's icons: every resource, unfolded
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            const nav = mobile ? '#queue-tab-body > .view-list' : '#queue-nav-list';
            await open('/queue');
            await waitFor(`!!document.querySelector('#queue-tab-body .queue-tab-table') && document.querySelectorAll('${nav} button[data-key="deploy:1"]').length === 1`, 'All resources and the Deploys queue', 10000);
            await ev(framesJs(2));
            if (mobile) await bottomNav('Resources');
            await shot(`resources-${w}`);
            const keys = await ev(`[...document.querySelectorAll('${nav} button[data-key]')].map(b => b.dataset.key)`);
            if (JSON.stringify(keys) !== JSON.stringify(KEYS)) { problems.push(w + ': the queues listed are ' + keys); continue; }
            if (!mobile) {
                assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-nav-list .view-list-title')].map(h => h.textContent)`), ['Resources', 'Deploys'], 'two sections');
                assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-nav-list .view-list-sub')].map(h => h.textContent)`), ['2 resources', 'Pool · 2 computers', '3 stages'], 'what each queue is, under its name');
                assert.equal(await ev(`[...document.querySelectorAll('#queue-nav-list button')].some(b => /Spread across computers/.test(b.textContent))`), false, 'Spread is not a sidebar entry');
            } else assert.equal(await ev(`[...document.querySelectorAll('${nav} .view-list-sub')].some(e => e.getClientRects().length)`), false, '390: the chips carry the name alone');
            assert.equal(await title(), 'All resources', w + ': /queue opens All resources (task #24936)');
            assert.equal(await tab(), 'Slots and line', 'All resources opens on Slots and line (and has History, task #29058; Spread is a pool\'s)');
            assert.equal(await searchVisible(), true, w + ': All resources has Search');
            if (mobile) { await ev(`document.querySelector('${nav} button[data-key="resource:heavy"]').click(); true`); await waitFor(`!!document.querySelector('#queue-tab-body > .queue-views-sub button[data-key="resource:mac-heavy/heavy"]')`, '390: the pool chip shows its computers', 10000); await ev(`document.querySelector('#queue-tab-body > .queue-views-sub button[data-key="resource:mac-heavy/heavy"]').click(); true`); }
            else { await ev(`document.querySelector('#queue-nav-list .view-list-fold[data-fold-key="heavy"]').click(); true`); await waitFor(`!!document.querySelector('#queue-nav-list button[data-key="resource:mac-heavy/heavy"]')`, 'the pool unfolds', 10000); await ev(`document.querySelector('#queue-nav-list button[data-key="resource:mac-heavy/heavy"]').click(); true`); } // mac-heavy is a computer of the pool heavy (task #24956)
            await waitFor(`location.search === '?resource=mac-heavy' && document.querySelector('#queue-tab-body h2').firstChild.textContent === 'mac-heavy'`, 'mac-heavy and its address', 10000);
            assert.equal(await ev(`document.querySelector('#queue-tab-body > .queue-tab-desc').textContent`), 'Resources · 2 slots', 'what it is, in one line; its how-to is behind the (i) (task #24936)');
            assert.equal(await ev(`!!document.querySelector('#queue-tab-body h2 .ainfo-btn[aria-label="About mac-heavy"]')`), true);
            assert.equal(await tab(), 'Slots and line');
            assert.equal(await searchVisible(), true, w + ': Slots and line has Search');
            assert.equal(await ev(`window.__spreadReads`), 0, 'Slots and line does not fetch Spread');
            // the pool, then its Spread tab
            await ev(`document.querySelector('${nav} button[data-key="resource:heavy"]').click(); true`);
            await waitFor(`location.search === '?resource=heavy' && document.querySelector('#queue-tab-body h2').textContent === 'heavy'`, 'the pool and its address', 10000);
            assert.equal(await ev(`document.querySelector('#queue-tab-body > .queue-tab-desc').textContent`), 'Resources · Pool · 2 computers');
            await waitFor(`document.querySelectorAll('#queue-tab-body tbody tr[data-key], #queue-tab-body .dt-mail-row').length === 2`, 'the pool\'s holder and its line', 10000);
            await ev(framesJs(2));
            await shot(`pool-${w}`);
            await ev(`document.getElementById('queue-res-tab-spread').click(); true`);
            await waitFor(`!!document.querySelector('#queue-tab-body .queue-spread') && location.search === '?resource=heavy&tab=spread'`, 'Spread tab and its address', 10000);
            const t = await ev(`document.querySelector('#queue-tab-body .queue-spread').textContent`);
            assert.match(t, /epoch-go/); assert.match(t, /1 of 2/); assert.match(t, /go test 9, node \(CDP\) 3/);
            assert.match(t, /Not met: Test commands ran on 2 computers/); assert.match(t, /Met: No wait over 5 minutes/);
            assert.equal(await title(), 'heavy'); assert.equal(await tab(), 'Spread across computers');
            assert.equal(await ev(`document.activeElement?.id`), 'queue-res-tab-spread', 'the keyboard stays on the tab pressed');
            assert.equal(await ev(`document.getElementById('queue-res-panel').getAttribute('aria-labelledby')`), 'queue-res-tab-spread');
            assert.equal(await ev(`!!document.querySelector('#queue-tab-body .queue-tab-table')`), false);
            assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, 'no sideways page scroll');
            await ev(framesJs(2));
            if (mobile) await bottomNav('Spread');
            await shot(`spread-${w}`);
            if (await searchVisible()) problems.push(w + ': Spread has an ineffective Search');
            await Page.reload(); await Page.loadEventFired(); await install(); await coralReady(ev);
            await waitFor(`!!document.querySelector('#queue-tab-body .queue-spread')`, 'reload keeps Spread', 10000);
            await ev(framesJs(2));
            if (await searchVisible()) problems.push(w + ': reload shows ineffective Search');
            // Home goes back to Slots and line (Left is History now, task #29058)
            await ev(`document.getElementById('queue-res-tab-spread').focus(); document.getElementById('queue-res-tab-spread').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); true`);
            await waitFor(`location.search === '?resource=heavy' && !!document.querySelector('#queue-tab-body .queue-tab-table') && document.activeElement?.id === 'queue-res-tab-slots'`, 'Home key to Slots and line', 10000);
            await ev(framesJs(2));
            assert.equal(await searchVisible(), true, w + ': Slots and line restores Search');
            await ev(`history.back(); true`);
            await waitFor(`location.search === '?resource=heavy&tab=spread' && !!document.querySelector('#queue-tab-body .queue-spread')`, 'Back keeps Spread', 10000);
            // the Deploys queue
            await ev(`document.querySelector('${nav} button[data-key="deploy:1"]').click(); true`);
            await waitFor(`location.search === '?deploy=1' && /^sample main/.test(document.querySelector('#queue-tab-body h2')?.textContent || '')`, 'the Deploys queue and its address', 10000);
            assert.equal(await ev(`document.querySelector('#queue-tab-body h2 .queue-experimental')?.textContent`), 'Experimental');
            assert.equal(await ev(`!!document.querySelector('#queue-tab-body .queue-merges select:not(.team-picker-native)')`), false, 'the sidebar picks the queue: no select on the page');
            await shot(`deploys-${w}`);
            if (!mobile) {
                assert.deepEqual(await ev(`[...document.querySelectorAll('#sidebar-rail-queue button')].map(b => b.dataset.key)`), RAIL);
                await ev(`document.querySelector('#sidebar-rail-queue button[data-key="resource:mac-heavy"]').click(); true`);
                await waitFor(`location.search === '?resource=mac-heavy' && !!document.querySelector('#queue-tab-body .queue-tab-table')`, 'rail selects mac-heavy', 10000);
            }
        }
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await open('/queue?view=spread'); // the old address of Spread across computers: the first pool's Spread tab
        await waitFor(`!!document.querySelector('#queue-tab-body .queue-spread') && document.querySelector('#queue-tab-body h2').textContent === 'heavy'`, 'old Spread address', 10000);
        await open('/queue?view=merges'); // the old address of Merges
        await waitFor(`/^sample main/.test(document.querySelector('#queue-tab-body h2').textContent)`, 'old Merges address', 10000);
        await open('/queue?view=resources');
        await waitFor(`!!document.querySelector('#queue-tab-body .queue-tab-table') && document.querySelector('#queue-tab-body h2').textContent === 'All resources'`, 'old Resources address: All resources (task #24936)', 10000);
        await open('/queue?view=spread&view=spread');
        await waitFor(`!!document.querySelector('#queue-tab-body .queue-tab-table') && document.querySelector('#queue-tab-body h2').textContent === 'All resources'`, 'repeated view parameters open All resources', 10000);
        if (process.env.QUEUES_MOCK_DIR) { // the spec's mock 1 at the same widths, for the side-by-side review (task #24835)
            const tree = await Page.getFrameTree();
            for (const w of [1280, 390]) {
                await Emulation.setDeviceMetricsOverride({ width: w === 390 ? 430 : 1300, height: 900, deviceScaleFactor: 1, mobile: false });
                await Page.setDocumentContent({ frameId: tree.frameTree.frame.id, html: require('node:fs').readFileSync(require('node:path').join(process.env.QUEUES_MOCK_DIR, `mock-${w}.html`), 'utf8') });
                await ev(framesJs(2)); await shot(`mock-${w}`);
            }
        }
        assert.deepEqual(problems, []);
        console.log('PASS Queues: Resources and Deploys sections, Spread a tab of the resource, desktop/phone navigation, rail, reload, Back and the old addresses');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
