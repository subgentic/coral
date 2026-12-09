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
        approved_head: (String(id) + 'abcdef0123456789').repeat(4).slice(0, 40), landed: { state: landed, error: '' }, release, batch: null, place: id - 3000, base: '', sent_back: null, requested_by: { name: 'Builder', operator: false }, stage, stage_value: value });
    const stagesOf = () => [{ key: 'approved', word: 'Ready' }, { key: 'staging', word: 'On staging', reached: { on_branch: 'staging' } }, { key: 'merged', word: 'Merged', reached: { on_branch: 'main' } }, { key: 'shipped', word: 'Shipped', reached: { in_tag: 'v1.*' }, group: !window.__noGroup }];
    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; if (p !== '/api/merges') return old(u, o);
        const rows = [row(3001, 'Shipped change', 'shipped', 'v1.0.0', 'yes', { state: 'released', version: 'v1.0.0' }), row(3002, 'Merged change', 'merged', '', 'yes', { state: 'next', version: 'v1.0.1' }),
            row(3003, 'Second merged change', 'merged', '', 'yes', { state: 'next', version: 'v1.0.1' }), row(3004, 'Not on any branch yet', 'approved', '', 'no', { state: 'none' })];
        const body = { queue: { id: 1, name: 'Shop', definition: { description: '', columns: {}, stages: {} }, stages: stagesOf(), repository: { name: 'repo', branch: 'main', available: true, reason: '' } }, queues: [{ id: 1, name: 'Shop' }], next_version: 'v1.0.1',
            releases: [{ state: 'next', version: 'v1.0.1', count: 2 }, { state: 'released', version: 'v1.0.0', count: 1 }, { state: 'none', version: '', count: 1 }],
            stage_counts: [{ key: 'approved', word: 'Ready', count: 1 }, { key: 'staging', word: 'On staging', count: 0 }, { key: 'merged', word: 'Merged', count: 2 }, { key: 'shipped', word: 'Shipped', count: 1 }], rows, capped: false };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; })();`;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'queue-merges-stages');
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: MOCK });
        for (const [width, theme] of [[1280, 'light'], [390, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 760, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=merges' }); await Page.loadEventFired(); await coralReady(ev); await setTheme(ev, theme);
            await openMergeGroups(ev, waitFor);
            await waitFor(`/Shipped change/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'the Merges list', 15000);
            await shot(`${width}-${theme}-1-stage-list`);
            const tiles = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-tile')].filter(n => n.getClientRects().length).map(n => [...n.children].map(c => c.textContent.trim()).join('|'))`);
            check(JSON.stringify(tiles) === JSON.stringify(['1|Ready|a review approved it', '0|On staging|commit or its patch is on staging', '2|Merged|commit or its patch is on main', '1|Shipped|a v1.* tag holds it']), `${width} ${theme}: the pipeline draws every stage of the list in its words with its check, a stage with none too`, tiles);
            const stageWords = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-stage')].filter(n => n.getClientRects().length).map(n => n.textContent.trim())`);
            check(JSON.stringify(stageWords) === JSON.stringify(['Merged', 'Merged', 'Shipped', 'Ready']), `${width} ${theme}: each row shows the stage the server placed it in (rows sit under their release groups)`, stageWords);
            const sub = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-stage')].filter(n => n.getClientRects().length).map(n => n.parentElement.querySelector('.queue-merge-meta')?.textContent.trim())`);
            check(sub[0] === 'On main' && sub[2] === 'v1.0.0' && /^Approved/.test(sub[3]), `${width} ${theme}: the proof line says the branch or the tag it reached`, sub);
            const groups = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-group')].filter(n => n.getClientRects().length).map(n => n.textContent.replace(/\\s+/g, ' ').trim())`);
            check(groups.some(g => /v1\.0\.1/.test(g) && /2 Merged/.test(g)) && !groups.some(g => /Landed|Released|Waiting/.test(g)), `${width} ${theme}: a release group counts its own rows by the list's words`, groups);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${width} ${theme}: no sideways overflow`);
            // no stage groups under a tag: the rows group by the stage they stand in, the furthest first
            await ev(`window.__noGroup = true; [...document.querySelectorAll('.queue-merges button')].find(b => b.textContent === 'Refresh').click(); true`);
            await waitFor(`[...document.querySelectorAll('.queue-merges .queue-merge-group strong')].some(n => /Shipped · 1/.test(n.textContent))`, 'the stage groups', 8000);
            const heads = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-group strong')].filter(n => n.getClientRects().length).map(n => n.textContent.trim())`);
            await shot(`${width}-${theme}-2-grouped-by-stage`);
            check(JSON.stringify(heads) === JSON.stringify(['Shipped · 1', 'Merged · 2', 'Ready · 1']), `${width} ${theme}: with no tag group the rows sit under their stage, the furthest first`, heads);
            await ev(`window.__noGroup = false; true`);
        }
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
