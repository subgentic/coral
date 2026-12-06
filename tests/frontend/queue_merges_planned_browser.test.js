// Task #24671 (Operator 2026-12-06: 'why didn't you add a 2.1.31 tag?'): a batch planned for a release groups its waiting changes under 'v9.9.9 · planned', above 'Not in a release';
// once a tag holds them they sit under that tag. /api/merges answers from the page (the shape the server sends, proved by Go's TestMergesGroupsAPlannedReleaseAndGitWins); isolated runner server, no agent launched.
// 1280 light and 390 dark; before (planned) and after (tagged) frames under CORAL_SCREENSHOT_DIR.
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const { BASE } = require('./test_base');
const shotFactory = require('./helpers/scene_shots');
const MOCK = `(() => { const old = window.fetch.bind(window); window.__tagged = false;
    const row = (id, title, landed, release, batch) => ({ task_id: id, title, board: 'team-a', author: 'Builder', reviewers: [{ name: 'Reviewer', verdict: 'approved', at: '2026-12-05T12:00:00Z' }], approved_at: '2026-12-05T12:00:00Z',
        approved_head: (String(id) + 'abcdef0123456789').repeat(4).slice(0, 40), landed: { state: landed, error: '' }, release, batch, place: id - 2000, base: '', sent_back: null, requested_by: { name: 'Builder', operator: false } });
    const batch = { number: 1, state: 'building', tested_head: '', run: '', release: 'v9.9.9', result: '', note: '' };
    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; if (p !== '/api/merges') return old(u, o);
        const t = window.__tagged, r = t ? { state: 'released', version: 'v9.9.9' } : { state: 'planned', version: 'v9.9.9' };
        const rows = [row(2001, 'Waiting change one', t ? 'yes' : 'no', r, batch), row(2002, 'Waiting change two', t ? 'yes' : 'no', r, batch), row(2003, 'Landed, not yet tagged', 'yes', r, batch),
            row(2004, 'Released earlier', 'yes', { state: 'released', version: 'v9.9.8' }, null), row(2005, 'Not in any batch', 'no', { state: 'none' }, null)];
        const groups = [t ? { state: 'released', version: 'v9.9.9', count: 3 } : { state: 'planned', version: 'v9.9.9', count: 3 }, { state: 'released', version: 'v9.9.8', count: 1 }, { state: 'none', version: '', count: 1 }];
        if (t) groups.sort((a, b) => (a.version < b.version) - (a.version > b.version) || 0);
        const body = { queue: { id: 1, name: 'Main', repository: { name: 'repo', branch: 'main', available: true, reason: '' } }, queues: [{ id: 1, name: 'Main' }], next_version: 'v9.9.10', releases: groups, rows, capped: false };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; })();`;
const headings = `[...document.querySelectorAll('.queue-merges .queue-merge-group strong')].filter(n => n.getClientRects().length).map(n => n.textContent.trim())`;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'queue-merges-planned');
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: MOCK });
        for (const [width, theme] of [[1280, 'light'], [390, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 760, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=merges' }); await Page.loadEventFired(); await coralReady(ev); await setTheme(ev, theme);
            await waitFor(`/Waiting change one/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'the Merges list', 15000);
            const before = await ev(headings);
            await shot(`${width}-${theme}-1-planned`);
            check(before[0] === 'v9.9.9 · planned', `${width} ${theme}: the planned release is the first group`, before);
            check(before.indexOf('Not in a release') > before.indexOf('v9.9.9 · planned'), `${width} ${theme}: it sits above Not in a release`, before);
            const held = await ev(`(() => { const t = document.querySelector('#queue-tab-body').textContent; return ['Waiting change one', 'Waiting change two', 'Landed, not yet tagged'].every(s => t.includes(s)); })()`);
            check(held, `${width} ${theme}: the planned group holds its waiting and landed changes`);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${width} ${theme}: no sideways overflow`);
            // a tag now holds them: the Refresh button reads the list again
            await ev(`window.__tagged = true; [...document.querySelectorAll('.queue-merges button')].find(b => b.textContent === 'Refresh').click(); true`);
            await waitFor('!(' + headings + ').some(t => /planned/.test(t))', 'the tagged list', 8000);
            const after = await ev(headings);
            await shot(`${width}-${theme}-2-tagged`);
            check(after[0] === 'v9.9.9' && !after.some(t => /planned/.test(t)), `${width} ${theme}: once a tag holds them they sit under the tag`, after);
        }
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
