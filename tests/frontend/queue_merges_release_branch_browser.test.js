const { openMergeGroups } = require('./helpers/merges_groups');
// Task #24840 (Queues slice 5b): changes land on a release branch first: Approved, On release branch, On main, Tagged; a release group names its branch and who named it and counts its own rows per stage; a row says how it was found (same patch, named by its task) and what it waits on when that is not git.
// /api/merges is answered from the page in the shape the server sends (proved by Go's TestMergesCustomStageListPlacesRowsByTheirChecks); isolated runner server, no agent launched.
// 1280 light and 390 dark, frames under CORAL_SCREENSHOT_DIR.
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const { BASE } = require('./test_base');
const shotFactory = require('./helpers/scene_shots');
const MOCK = `(() => { const old = window.fetch.bind(window);
    const sha = id => (String(id) + 'abcdef0123456789').repeat(4).slice(0, 40);
    const row = (id, title, stage, release, batch, extra = {}) => ({ task_id: id, title, board: 'mobile', author: 'App Dev', reviewers: [{ name: 'Reviewer', verdict: 'approved', at: '2026-12-05T12:00:00Z' }], approved_at: '2026-12-05T12:00:00Z',
        approved_head: sha(id), landed: { state: stage === 'approved' ? 'no' : 'yes', error: '' }, release, batch, place: id - 4000, base: '', sent_back: null, requested_by: { name: 'App Dev', operator: false }, stage, ...extra });
    const b7 = { number: 7, state: 'landed', tested_head: '', run: '', release: 'v0.9.4', branch: 'release/v0.9.4', branch_by: 'DevOps', result: 'pass', note: '' };
    const stages = [{ key: 'approved', word: 'Approved' }, { key: 'on_release', word: 'On release branch', reached: { on_branch: { of: 'release' } } }, { key: 'on_main', word: 'On main', reached: { on_branch: 'main' } }, { key: 'tagged', word: 'Released', reached: { in_tag: 'v*' }, group: true }];
    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; if (p !== '/api/merges') return old(u, o);
        const planned = { state: 'planned', version: 'v0.9.4' };
        const rows = [row(4001, 'Offline cart', 'on_main', planned, b7, { stage_match: { branch: 'main', how: 'same_patch', sha: 'e96703aa93' + '0'.repeat(30) } }), row(4002, 'Push notice wording', 'on_release', planned, b7, { stage_match: { branch: 'release/v0.9.4', how: 'ancestor', sha: sha(4002) } }),
            row(4003, 'Crash on empty wishlist', 'on_release', planned, b7, { stage_match: { branch: 'release/v0.9.4', how: 'task_commit', sha: '19d4c6a0e8' + '0'.repeat(30) } }), row(4004, 'Larger tap targets', 'approved', planned, { ...b7, number: 9, state: 'testing' }),
            row(4005, 'Settings search', 'approved', { state: 'none' }, null, { stage_note: 'a batch with a release: its branch is not known yet' }), row(4006, 'Faster image cache', 'tagged', { state: 'released', version: 'v0.9.3' }, null, { stage_value: 'v0.9.3' })];
        const counts = [{ key: 'approved', word: 'Approved', count: 2 }, { key: 'on_release', word: 'On release branch', count: 2 }, { key: 'on_main', word: 'On main', count: 1 }, { key: 'tagged', word: 'Released', count: 1 }];
        const body = { queue: { id: 1, name: 'Shop mobile', definition: { description: '', columns: {}, stages: {} }, stages, repository: { name: 'repo', branch: 'main', available: true, reason: '' } }, queues: [{ id: 1, name: 'Shop mobile' }], next_version: '',
            releases: [{ state: 'planned', version: 'v0.9.4', count: 4 }, { state: 'released', version: 'v0.9.3', count: 1 }, { state: 'none', version: '', count: 1 }], stage_counts: counts, rows, capped: false };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; })();`;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'queue-merges-release-branch');
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: MOCK });
        for (const [width, theme] of [[1280, 'light'], [390, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width, height: width === 390 ? 2300 : 1000, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=merges' }); await Page.loadEventFired(); await coralReady(ev); await setTheme(ev, theme);
            await openMergeGroups(ev, waitFor);
            await waitFor(`/Offline cart/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'the Merges list', 15000);
            await shot(`${width}-${theme}-1-release-branch`);
            const heads = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-group')].filter(n => n.getClientRects().length).map(n => n.textContent.replace(/\\s+/g, ' ').trim())`);
            check(heads.some(h => /v0\.9\.4 · planned · branch release\/v0\.9\.4 \(named by DevOps\)/.test(h) && /1 Approved · 2 On release branch · 1 On main/.test(h)), `${width} ${theme}: a planned release names its branch and who named it, and counts its rows per stage`, heads);
            const tiles = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-tile')].filter(n => n.getClientRects().length).map(n => [...n.children].map(c => c.textContent.trim()).join('|'))`);
            check(JSON.stringify(tiles) === JSON.stringify(['2|Approved|a review approved it', "2|On release branch|on its release's branch", '1|On main|commit or its patch is on main', '1|Released|a v* tag holds it']), `${width} ${theme}: the strip reads Approved, On release branch, On main, Released`, tiles);
            const body = await ev(`document.querySelector('#queue-tab-body').textContent.replace(/\\s+/g, ' ')`);
            check(await ev(`[...document.querySelectorAll('.dt-row, .mail-row')].some(n => n.getClientRects().length && /Faster image cache/.test(n.textContent) && /Released/.test(n.textContent) && /v0\\.9\\.3/.test(n.textContent))`), `${width}: released row names the first containing tag`);
            check(/on main as e96703aa93 · same patch/.test(body) && /on release\/v0\.9\.4 as 19d4c6a0e8 · named by its task/.test(body), `${width} ${theme}: a change found by its patch or named by its task says so`);
            check(/a batch with a release: its branch is not known yet/.test(body), `${width} ${theme}: a change with no release branch says what it waits on`);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${width} ${theme}: no sideways overflow`);
        }
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
