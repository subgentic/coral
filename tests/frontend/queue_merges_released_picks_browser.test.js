const { openMergeGroups } = require('./helpers/merges_groups');
// Task #25225 (Operator 13:12Z: v2.1.32 showed '12 Waiting' under 'planned' and '27 Released' under a second v2.1.32 group, both tags existing): once a release is tagged the Merges view has ONE group for it, its picks are Released
// in it, no 'planned' group of a tagged release is left, and a task its batch holds that no tag holds says 'not found in a release'. /api/merges is mocked with the old answer (before) and the shape the server now sends (after;
// proved by Go's TestATaggedReleaseShowsItsPicksReleasedAndNoPlannedGroup); isolated runner server, no agent launched. 1280 light and 390 dark, before/after frames under CORAL_SCREENSHOT_DIR.
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const { BASE } = require('./test_base');
const shotFactory = require('./helpers/scene_shots');
const MOCK = `(() => { const old = window.fetch.bind(window); window.__fixed = false;
    const row = (id, title, landed, release, extra = {}) => Object.assign({ task_id: id, title, board: 'team-a', author: 'Builder', reviewers: [{ name: 'Reviewer', verdict: 'approved', at: '2026-12-05T12:00:00Z' }], approved_at: '2026-12-05T12:00:00Z',
        approved_head: (String(id) + 'abcdef0123456789').repeat(4).slice(0, 40), landed: { state: landed, error: '' }, release, batch: { number: 3, state: 'landed', tested_head: '', run: '', release: 'v9.9.9', result: '', note: '' }, place: id - 2000, base: '', sent_back: null, requested_by: { name: 'Builder', operator: false } }, extra);
    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; if (p !== '/api/merges') return old(u, o); const fixed = window.__fixed;
        const picks = [2001, 2002, 2003].map(id => row(id, 'Cherry-picked change ' + (id - 2000), 'no', fixed ? { state: 'released', version: 'v9.9.9' } : { state: 'planned', version: 'v9.9.9' }));
        const merged = row(2004, 'Merged change', 'yes', { state: 'released', version: 'v9.9.9' });
        const lost = row(2005, 'Rewritten by hand', 'no', fixed ? { state: 'none' } : { state: 'planned', version: 'v9.9.9' }, fixed ? { not_found_in: 'v9.9.9', release_note: 'not found in a release' } : {});
        const rows = [...picks, merged, lost];
        const groups = fixed ? [{ state: 'released', version: 'v9.9.9', count: 4 }, { state: 'none', version: '', count: 1 }] : [{ state: 'planned', version: 'v9.9.9', count: 4 }, { state: 'released', version: 'v9.9.9', count: 1 }];
        const body = { queue: { id: 1, name: 'Main', repository: { name: 'repo', branch: 'main', available: true, reason: '' } }, queues: [{ id: 1, name: 'Main' }], next_version: 'v9.9.10', releases: groups, rows, capped: false };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; })();`;
const headings = `[...document.querySelectorAll('.queue-merges .queue-merge-group strong')].filter(n => n.getClientRects().length).map(n => n.textContent.trim())`;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'queue-merges-released-picks');
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: MOCK });
        for (const [width, theme] of [[1280, 'light'], [390, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 760, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=merges' }); await Page.loadEventFired(); await coralReady(ev); await setTheme(ev, theme);
            await openMergeGroups(ev, waitFor);
            await waitFor(`/Cherry-picked change 1/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'the Merges list', 15000);
            const before = await ev(headings);
            await shot(`${width}-${theme}-1-before`);
            check(before.some(t => /planned/.test(t)), `${width} ${theme}: (before) the tagged release still shows a planned group`, before);
            await ev(`window.__fixed = true; [...document.querySelectorAll('.queue-merges button')].find(b => b.textContent === 'Refresh').click(); true`);
            await waitFor('!(' + headings + ').some(t => /planned/.test(t))', 'the settled list', 8000);
            await openMergeGroups(ev, waitFor);
            const after = await ev(headings);
            await shot(`${width}-${theme}-2-after`);
            check(after.filter(t => t === 'v9.9.9').length === 1 && !after.some(t => /planned/.test(t)), `${width} ${theme}: one group for v9.9.9, no planned group`, after);
            const text = await ev(`document.querySelector('#queue-tab-body').textContent`);
            check(/not found in a release \(v9\.9\.9\)/.test(text), `${width} ${theme}: the task no tag holds says 'not found in a release'`);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${width} ${theme}: no sideways overflow`);
        }
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
