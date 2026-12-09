// Task #25341: current release open, tagged history folded under Shipped, newest first, with explicit Unknown reasons.
// API fixture only; isolated runner server, no agents launched. Screenshots at 1280 and 390.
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
    const stages = [{ key: 'approved', word: 'Approved' }, { key: 'on_release', word: 'On release branch', reached: { on_branch: { of: 'release' } } }, { key: 'on_main', word: 'On main', reached: { on_branch: 'main' } }, { key: 'tagged', word: 'Tagged', reached: { in_tag: 'v*' }, group: true }];
    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; if (p !== '/api/merges') return old(u, o);
        const planned = { state: 'planned', version: 'v0.9.4' };
        const rows = [row(4001, 'Offline cart', 'on_main', planned, b7, { stage_match: { branch: 'main', how: 'same_patch', sha: 'e96703aa93' + '0'.repeat(30) } }), row(4002, 'Push notice wording', 'on_release', planned, b7, { stage_match: { branch: 'release/v0.9.4', how: 'ancestor', sha: sha(4002) } }),
            row(4003, 'Crash on empty wishlist', 'on_release', planned, b7, { stage_match: { branch: 'release/v0.9.4', how: 'task_commit', sha: '19d4c6a0e8' + '0'.repeat(30) } }), row(4004, 'Larger tap targets', 'approved', planned, { ...b7, number: 9, state: 'testing' }),
            row(4005, 'Settings search', 'approved', { state: 'none' }, null, { stage_note: 'a batch with a release: its branch is not known yet' }), row(4006, 'Faster image cache', 'tagged', { state: 'released', version: 'v0.9.3' }, null, { stage_value: 'v0.9.3', shipped: true }), row(4007, 'Old missing commit', 'unknown', { state: 'unknown', version: 'v0.9.2' }, null, { shipped: true, landed: { state: 'unknown', error: 'The commit was not found in this repository.' }, stage_error: 'The commit was not found in this repository.' }), row(4008, 'Current missing commit', 'unknown', planned, b7, { landed: { state: 'unknown', error: 'The commit was not found in this repository.' }, stage_error: 'The commit was not found in this repository.' })];
        const counts = [{ key: 'approved', word: 'Approved', count: 2 }, { key: 'on_release', word: 'On release branch', count: 2 }, { key: 'on_main', word: 'On main', count: 1 }, { key: 'tagged', word: 'Tagged', count: 1 }];
        const body = { queue: { id: 1, name: 'Shop mobile', definition: { description: '', columns: {}, stages: {} }, stages, repository: { name: 'repo', branch: 'main', available: true, reason: '' } }, queues: [{ id: 1, name: 'Shop mobile' }], next_version: '',
            releases: [{ state: 'planned', version: 'v0.9.4', count: 4 }, { state: 'released', version: 'v0.9.3', count: 1 }, { state: 'none', version: '', count: 1 }], stage_counts: counts, rows: location.search.includes("single=1") ? rows.filter(r => r.task_id !== 4007) : rows, capped: false };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; })();`;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'queue-merges-shipped');
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: MOCK });
        for (const [width, theme, single] of [[1280, 'light', false], [390, 'dark', false], [1280, 'light', true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height: width === 390 ? 2300 : 1500, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=merges' + (single ? '&single=1' : '') }); await Page.loadEventFired(); await coralReady(ev); await setTheme(ev, theme);
            await waitFor(`/Offline cart/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'the Merges list', 15000);
            await shot(`${width}-${theme}-1-release-branch`);
            const shipped = await ev(`(() => { const d = document.querySelector('.queue-merges-shipped'); return d ? { open: d.open, text: d.querySelector('summary').textContent } : null })()`);
            check(await ev(`document.querySelector('#queue-tab-body').textContent.includes('The commit was not found in this repository.')`), `${width}: Unknown says why`);
            check(shipped?.text === (single ? 'Shipped · 1 release' : 'Shipped · 2 releases'), `${width}: release count grammar`, shipped);
            check(shipped && !shipped.open && /Shipped/.test(shipped.text), `${width}: shipped releases closed by default`, shipped);
            check(await ev(`[...document.querySelectorAll('.dt-primary')].filter(n => n.getClientRects().length).some(n => /Offline cart/.test(n.textContent))`), `${width}: release in progress stays open`);
            check(await ev(`![...document.querySelectorAll('.dt-primary')].filter(n => n.getClientRects().length).some(n => /Faster image cache/.test(n.textContent))`), `${width}: shipped rows are folded`);
            if (shipped) {
                await ev(`document.querySelector('.queue-merges-shipped summary').click()`);
                if (!single) check(await ev(`Array.from(document.querySelectorAll('.queue-merges-shipped .queue-merge-group')).map(n => n.textContent).join(' ').match(/v0\\.9\\.3[\\s\\S]*v0\\.9\\.2/) !== null`), `${width}: shipped releases newest first`);
                await ev(`[...document.querySelectorAll('.queue-merges-shipped button')].find(n => /v0.9.3/.test(n.textContent))?.click()`);
                check(await ev(`[...document.querySelectorAll('.queue-merges-shipped .dt-primary')].some(n => n.getClientRects().length && /Faster image cache/.test(n.textContent))`), `${width}: opening a shipped release shows its rows`);
                await shot(`${width}-${theme}-2-shipped-open`);
            }
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${width} ${theme}: no sideways overflow`);
        }
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
