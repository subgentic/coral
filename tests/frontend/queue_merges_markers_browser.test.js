const { openMergeGroups } = require('./helpers/merges_groups');
// Task #24839 (Queues slice 5): a Deploys queue with its own stage list: four stages in its own words and order, every row in the stage the server says, the pipeline and each release group counting per stage.
// /api/merges is answered from the page in the shape the server sends (proved by Go's TestMergesCustomStageListPlacesRowsByTheirChecks); isolated runner server, no agent launched.
// 1280 light and 390 dark, frames under CORAL_SCREENSHOT_DIR.
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const { BASE } = require('./test_base');
const shotFactory = require('./helpers/scene_shots');
const MOCK = `(() => { const old = window.fetch.bind(window);
    const row = (id, title, stage, value, landed, release) => ({ task_id: id, title, board: 'team-a', author: 'Builder', reviewers: [{ name: 'Reviewer', verdict: 'approved', at: '2026-12-05T12:00:00Z' }], approved_at: '2026-12-05T12:00:00Z',
        approved_head: (String(id) + 'abcdef0123456789').repeat(4).slice(0, 40), landed: { state: landed, error: '' }, release, batch: null, place: id - 3000, base: '', sent_back: null, requested_by: { name: 'Builder', operator: false }, stage, stage_value: value, stage_marker: stage === 'staging' ? {who:'Deploy script',ref:'https://ci.example/12'} : null });
    const stagesOf = () => [{ key: 'approved', word: 'Ready' }, { key: 'staging', word: 'Staging', reached: { marker: 'staging' } }, { key: 'merged', word: 'Merged', reached: { on_branch: 'main' } }, { key: 'shipped', word: 'Shipped', reached: { in_tag: 'v1.*' }, group: !window.__noGroup }];
    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; if (p !== '/api/merges') return old(u, o);
        const rows = [row(3001, 'Shipped change', 'shipped', 'v1.0.0', 'yes', { state: 'released', version: 'v1.0.0' }), row(3002, 'Staged change', 'staging', '', 'yes', { state: 'next', version: 'v1.0.1' }),
            row(3003, 'Second staged change', 'staging', '', 'yes', { state: 'next', version: 'v1.0.1' }), row(3004, 'Not on any branch yet', 'approved', '', 'no', { state: 'none' })];
        const body = { queue: { id: 1, name: 'Shop', definition: { description: '', columns: {}, stages: {} }, stages: stagesOf(), repository: { name: 'repo', branch: 'main', available: true, reason: '' } }, queues: [{ id: 1, name: 'Shop' }], next_version: 'v1.0.1',
            releases: [{ state: 'next', version: 'v1.0.1', count: 2 }, { state: 'released', version: 'v1.0.0', count: 1 }, { state: 'none', version: '', count: 1 }],
            stage_counts: [{ key: 'approved', word: 'Ready', count: 1 }, { key: 'staging', word: 'On staging', count: 0 }, { key: 'merged', word: 'Merged', count: 2 }, { key: 'shipped', word: 'Shipped', count: 1 }], rows, capped: false };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; })();`;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'queue-merges-markers');
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: MOCK });
        for (const [width, theme] of [[1280, 'light'], [390, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 760, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=merges' }); await Page.loadEventFired(); await coralReady(ev); await setTheme(ev, theme);
            await openMergeGroups(ev, waitFor);
            await waitFor(`/Shipped change/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'the Merges list', 15000);
            await shot(`${width}-${theme}-1-stage-list`);
            const tiles = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-tile')].filter(n => n.getClientRects().length).map(n => [...n.children].map(c => c.textContent.trim()).join('|'))`);
            check(tiles.includes('2|Staging|marker from the deploy script: staging'), `${width}: marker check is described as a marker`, tiles);
            await ev(`document.querySelector('.queue-merge-stage')?.scrollIntoView({block:'center'}); true`);
            await shot(`${width}-${theme}-2-marker-recorder`);
            const text = await ev(`document.querySelector('.queue-merges').textContent`);
            check(text.includes('Recorded by Deploy script · https://ci.example/12'), `${width}: marker proof names its recorder and reference`);
            check(!text.includes('Recorded by undefined'), `${width}: recorder is present`);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${width}: no sideways overflow`);

        }
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
