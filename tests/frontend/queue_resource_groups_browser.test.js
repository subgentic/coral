// Task #24956 (the Operator, 12-07, on the All resources page: "a resource group, and then all the resources within that group are under it, so we don't have as many things on the sidebar";
// mock approved the same day): the Queues sidebar's Resources are grouped by pool. All resources stays first; each pool is a group's head with the computers that are its members under it,
// and Other holds every resource in no pool. Groups start folded; the open resource's group unfolds. The chevron (pointer) and Right / Left (keyboard) fold a group by hand. A computer in two
// pools is a row under each, and only the row it was picked from is current. Saved ?resource=NAME addresses keep working and unfold the resource's first pool. On a phone the strip shows the
// groups, and a second strip under it the open group's computers ("Whole pool" first). The All resources table's resource headings carry a quiet underline (UI Accessibility on #24936).
// 1280 and 390, light and dark. Screenshots with CORAL_SCREENSHOT_DIR.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const sceneShots = require('./helpers/scene_shots');

const iso = ms => new Date(Date.now() + ms).toISOString();
const R = (name, slots, extra = {}) => ({ name, slots, holders: [], queue: [], ...extra });
const QUEUE = { resources: [
    R('cdp-pool', 5, { members: ['mac-heavy', 'mini'], queue: [{ id: 2, agent: 'QA Engineer', note: 'browser suites', task: 8, project: 'web', enqueued_at: iso(-30000), place: 1 }] }),
    R('cloud-pool', 2, { members: ['mac-light'] }),
    R('epoch-rig', 5, { machine: 'epoch' }),
    R('frontier', 4, { machine: 'frontier' }),
    R('go-pool', 5, { members: ['mini', 'mac-heavy'] }),
    R('mac-heavy', 3, { machine: 'Mac', holders: [{ id: 1, agent: 'Frontend Dev', note: 'go test ./...', task: 7, project: 'web', granted_at: iso(-60000), lease_until: iso(1500000) }] }),
    R('mac-light', 2, { machine: 'Mac' }),
    R('mini', 2, { machine: 'mini' })] };
const STUB = `(() => { const real = window.fetch.bind(window);
    const answers = { '/api/resources': ${JSON.stringify(QUEUE)}, '/api/merges/queues': { queues: [] } };
    window.fetch = (u, o = {}) => { const path = new URL(String(u), location.origin).pathname;
        if (answers[path] && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real(u, o); };
})();`;
const ROWS = `button[data-key^="resource:"], button[data-key^="group:"]`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'queue-groups');
    const open = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev); await waitFor(`!!document.querySelector('#queue-tab-body h2')`, 'Queues drawn', 10000); };
    const title = () => ev(`document.querySelector('#queue-tab-body h2').firstChild.textContent`);
    const keys = sel => ev(`[...document.querySelectorAll('${sel}')].map(b => b.dataset.key)`);
    const SIDE = '#queue-nav-list';
    const side = () => keys(`${SIDE} :is(${ROWS})`);
    const sideCurrent = () => ev(`[...document.querySelectorAll('${SIDE} button[aria-current="true"]')].map(b => b.dataset.key)`);
    const key = (k, sel = SIDE) => `document.querySelector('${sel} button[data-key="${k}"]')`;
    const press = async (k, code) => { await ev(`${key(k)}.focus(); true`); await client.Input.dispatchKeyEvent({ type: 'keyDown', key: code, code, windowsVirtualKeyCode: code === 'ArrowRight' ? 39 : 37 }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: code, code, windowsVirtualKeyCode: code === 'ArrowRight' ? 39 : 37 }); };
    const HEADS = ['resource:', 'resource:cdp-pool', 'resource:cloud-pool', 'resource:go-pool', 'group:/other'];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });

        // 1280: the column
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await open('/queue');
        await waitFor(`document.querySelectorAll('${SIDE} button[data-fold]').length === 4`, '1280: the groups are drawn', 10000).catch(async e => { throw new Error(e.message + ' ' + JSON.stringify(await side())); });
        assert.deepEqual(await side(), HEADS, '/queue: All resources, then each pool and Other, all folded (5 rows, not 9)');
        assert.deepEqual(await sideCurrent(), ['resource:']);
        assert.deepEqual(await ev(`[...document.querySelectorAll('${SIDE} button[data-fold]')].map(b => b.getAttribute('aria-expanded'))`), ['false', 'false', 'false', 'false'], 'a folded group says so');
        assert.deepEqual(await ev(`[...${key('group:/other')}.querySelectorAll('.view-list-name, .view-list-sub')].map(e => e.textContent)`), ['Other', '2 resources, in no pool']);
        assert.equal(await ev(`${key('resource:cdp-pool')}.querySelector('.view-list-count')?.textContent`), '1 waiting', 'a pool says who waits for it');
        assert.equal(await title(), 'All resources');
        assert.match(await ev(`getComputedStyle(document.querySelector('#queue-tab-body .queue-res-open')).textDecorationLine`), /underline/, 'a heading link in the table is underlined, so it reads as a link without a pointer');
        for (const theme of ['light', 'dark']) { await setTheme(ev, theme); await ev(framesJs(2)); await shot(`folded-1280-${theme}`); }

        // the chevron unfolds a pool by hand; the current row stays All resources
        await ev(`document.querySelector('${SIDE} .view-list-fold[data-fold-key="cdp-pool"]').click(); true`);
        await waitFor(`!!${key('resource:mini/cdp-pool')}`, 'the chevron unfolds cdp-pool', 5000);
        assert.deepEqual(await side(), ['resource:', 'resource:cdp-pool', 'resource:mac-heavy/cdp-pool', 'resource:mini/cdp-pool', 'resource:cloud-pool', 'resource:go-pool', 'group:/other'], 'its computers under it, in its order');
        assert.equal(await ev(`${key('resource:cdp-pool')}.getAttribute('aria-expanded')`), 'true');
        assert.equal(await ev(`${key('resource:mini/cdp-pool')}.classList.contains('view-list-child')`), true, 'drawn indented');
        assert.deepEqual(await sideCurrent(), ['resource:']);
        await ev(`document.querySelector('${SIDE} .view-list-fold[data-fold-key="cdp-pool"]').click(); true`);
        await waitFor(`!${key('resource:mini/cdp-pool')}`, 'the chevron folds it again', 5000);

        // the keyboard: Right unfolds a group's head, Left folds it, and the keyboard stays on it
        await press('group:/other', 'ArrowRight');
        await waitFor(`!!${key('resource:frontier')}`, 'Right unfolds Other', 5000);
        assert.deepEqual(await side(), [...HEADS, 'resource:epoch-rig', 'resource:frontier'], 'Other holds the resources in no pool');
        assert.equal(await ev(`document.activeElement?.dataset.key`), 'group:/other', 'the keyboard stays on the head');
        await press('group:/other', 'ArrowLeft');
        await waitFor(`!${key('resource:frontier')}`, 'Left folds Other', 5000);
        // Other has no view of its own: a click on it folds and unfolds it
        await ev(`${key('group:/other')}.click(); true`);
        await waitFor(`!!${key('resource:frontier')}`, 'a click unfolds Other', 5000);
        assert.equal(await title(), 'All resources', 'and opens nothing');

        // a computer picked under a pool: it opens, and that row is the one current
        await ev(`document.querySelector('${SIDE} .view-list-fold[data-fold-key="go-pool"]').click(); true`);
        await waitFor(`!!${key('resource:mini/go-pool')}`, 'go-pool unfolds', 5000);
        await ev(`${key('resource:mini/go-pool')}.click(); true`);
        await waitFor(`location.search === '?resource=mini' && document.querySelector('#queue-tab-body h2').firstChild.textContent === 'mini'`, 'mini under go-pool opens mini', 10000);
        assert.deepEqual(await sideCurrent(), ['resource:mini/go-pool'], 'only the row it was picked from is current');
        await ev(`document.querySelector('${SIDE} .view-list-fold[data-fold-key="cdp-pool"]').click(); true`);
        await waitFor(`!!${key('resource:mini/cdp-pool')}`, 'cdp-pool unfolds beside it', 5000);
        assert.deepEqual(await sideCurrent(), ['resource:mini/go-pool'], 'the same computer under cdp-pool is not current too');

        // a saved address: ?resource=mini unfolds its first pool; a pool opens unfolded; a resource in no pool unfolds Other
        await open('/queue?resource=mini');
        await waitFor(`!!${key('resource:mini/cdp-pool')}`, '?resource=mini unfolds cdp-pool', 10000);
        assert.deepEqual(await side(), ['resource:', 'resource:cdp-pool', 'resource:mac-heavy/cdp-pool', 'resource:mini/cdp-pool', 'resource:cloud-pool', 'resource:go-pool', 'group:/other']);
        assert.deepEqual(await sideCurrent(), ['resource:mini/cdp-pool']);
        assert.equal(await title(), 'mini');
        for (const theme of ['light', 'dark']) { await setTheme(ev, theme); await ev(framesJs(2)); await shot(`mini-1280-${theme}`); }
        await open('/queue?resource=go-pool');
        await waitFor(`!!${key('resource:mac-heavy/go-pool')}`, '?resource=go-pool unfolds go-pool', 10000);
        assert.deepEqual(await sideCurrent(), ['resource:go-pool']);
        await open('/queue?resource=frontier');
        await waitFor(`!!${key('resource:frontier')}`, '?resource=frontier unfolds Other', 10000);
        assert.deepEqual(await sideCurrent(), ['resource:frontier']);
        assert.equal(await title(), 'frontier');

        // 390: the groups in the strip, the open group's computers in a second strip under it
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        const TOP = '#queue-tab-body > .view-list:not(.queue-views-sub)', SUB = '#queue-tab-body > .queue-views-sub';
        const sel = s => ev(`document.querySelector('${s} button[aria-selected="true"]')?.dataset.key ?? null`);
        // All resources stays in view at the strip's left edge, and the open chip is in view beside it, not under it (the Orchestrator on the side-by-side: the mock has it so)
        const allInView = async label => { await ev(framesJs(3)); const r = await ev(`(() => { const nav = document.querySelector('${TOP} .view-list-nav'), n = nav.getBoundingClientRect(), a = nav.querySelector('button[data-key="resource:"]').getBoundingClientRect(), o = nav.querySelector('button[aria-selected="true"]').getBoundingClientRect(), hit = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2)?.closest('button')?.dataset.key; return { a: [a.left, a.right], o: [o.left, o.right], n: [n.left, n.right], hit }; })()`);
            assert.ok(r.a[0] >= r.n[0] - 1 && r.a[1] <= r.n[1] + 1 && r.hit === 'resource:', `${label}: All resources is in view and on top: ${JSON.stringify(r)}`);
            assert.ok(r.o[0] >= r.a[1] - 1 && r.o[1] <= r.n[1] + 1, `${label}: the open chip is in view beside it: ${JSON.stringify(r)}`); };
        await open('/queue');
        await waitFor(`document.querySelectorAll('${TOP} :is(${ROWS})').length === 5`, '390: the strip of groups', 10000).catch(async e => { throw new Error(e.message + ' ' + JSON.stringify(await keys(`#queue-tab-body button[data-key]`))); });
        assert.deepEqual(await keys(`${TOP} :is(${ROWS})`), HEADS, 'the strip: All resources, the pools and Other');
        assert.equal(await sel(TOP), 'resource:');
        assert.equal(await ev(`!!document.querySelector('${SUB}')`), false, 'All resources: no second strip');
        assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, 'no sideways page scroll');
        for (const theme of ['light', 'dark']) { await setTheme(ev, theme); await ev(framesJs(2)); await shot(`strip-390-${theme}`); }
        await ev(`${key('resource:cdp-pool', TOP)}.click(); true`);
        await waitFor(`location.search === '?resource=cdp-pool' && !!document.querySelector('${SUB}')`, 'a pool chip opens the pool and its computers', 10000);
        assert.deepEqual(await keys(`${SUB} button[data-key]`), ['resource:cdp-pool', 'resource:mac-heavy/cdp-pool', 'resource:mini/cdp-pool']);
        assert.equal(await ev(`${key('resource:cdp-pool', SUB)}.textContent`), 'Whole pool');
        assert.equal(await sel(SUB), 'resource:cdp-pool');
        await ev(`${key('resource:mini/cdp-pool', SUB)}.click(); true`);
        await waitFor(`location.search === '?resource=mini' && document.querySelector('#queue-tab-body h2').firstChild.textContent === 'mini'`, 'a computer chip opens it', 10000);
        assert.equal(await sel(TOP), 'resource:cdp-pool', 'its pool stays the open group');
        assert.equal(await sel(SUB), 'resource:mini/cdp-pool');
        await allInView('390 mini under cdp-pool');
        const h = await ev(`document.querySelector('${SUB} button[aria-selected="true"]').getBoundingClientRect().height`);
        assert.ok(h >= 44, 'a computer chip is a 44 px target: ' + h);
        for (const theme of ['light', 'dark']) { await setTheme(ev, theme); await ev(framesJs(2)); await shot(`mini-390-${theme}`); }
        await ev(`${key('group:/other', TOP)}.click(); true`);
        await waitFor(`location.search === '?resource=epoch-rig'`, 'the Other chip opens its first resource', 10000);
        assert.equal(await sel(TOP), 'group:/other');
        assert.deepEqual(await keys(`${SUB} button[data-key]`), ['resource:epoch-rig', 'resource:frontier'], 'Other has no Whole pool');
        await allInView('390 Other, the last group');
        await ev(`${key('resource:go-pool', TOP)}.click(); true`);
        await waitFor(`location.search === '?resource=go-pool'`, 'the go-pool chip', 10000);
        await allInView('390 go-pool');
        console.log('PASS Queues resource groups: pools fold their computers under them at 1280, Other holds the rest, chevron and keys fold, one current row, saved addresses unfold, two strips at 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
