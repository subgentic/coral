// Task #24842 (Queues slice 7): hold, then the Operator's OK. A stage that needs a gate run or the OK shows it in the strip; each row says what it waits on; a batch waiting for the OK is one banner with Approve and
// Hold that answer the question in Needs you; an item on hold says why and by whom. /api/merges is answered from the page in the shape the server sends (proved by Go's TestDeployStepsWaitingOnGateOKAndHold);
// isolated runner server, no agent launched. 1280 light and 390 dark, frames under CORAL_SCREENSHOT_DIR.
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const { BASE } = require('./test_base');
const shotFactory = require('./helpers/scene_shots');
const MOCK = `(() => { const old = window.fetch.bind(window); window.__claims = [];
    const sha = id => (String(id) + 'abcdef0123456789').repeat(4).slice(0, 40);
    const row = (id, title, board, author, stage, batch, waiting, extra = {}) => ({ task_id: id, title, board, author, reviewers: [{ name: 'Reviewer', verdict: 'approved', at: '2026-12-05T12:00:00Z' }], approved_at: '2026-12-05T12:00:00Z',
        approved_head: sha(id), landed: { state: stage === 'approved' ? 'no' : 'yes', error: '' }, release: { state: 'none' }, batch, place: id - 5000, base: '', sent_back: null, requested_by: { name: author, operator: false }, stage, waiting_on: waiting, ...extra });
    const b = (number, state, result) => ({ number, state, tested_head: '', run: '', release: '', branch: '', branch_by: '', result, note: '' });
    const stages = [{ key: 'approved', word: 'Approved' }, { key: 'merged', word: 'Merged', reached: { on_branch: 'main' }, needs: [{ gate: 'batch' }] }, { key: 'staging', word: 'Staging', reached: { marker: 'staging' } }, { key: 'production', word: 'Production', reached: { marker: 'production' }, needs: [{ ok: 'operator' }] }];
    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname;
        if (/\\/asks\\/\\d+\\/buttons\\/\\d+\\/claim$/.test(p)) { window.__claims.push(p); return Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } })); }
        if (p !== '/api/merges') return old(u, o);
        const ok = { kind: 'ok', text: 'Your OK', detail: 'asked by DevOps' };
        const rows = [row(5001, 'Checkout retries', 'web', 'Backend Dev', 'staging', b(12, 'passed', 'pass'), ok, { stage_marker: { commit: sha(5001), who: 'Deployer', at: '2026-12-07T01:00:00Z', ref: '' } }),
            row(5002, 'Cart badge count', 'web', 'Frontend Dev', 'staging', b(12, 'passed', 'pass'), ok, { stage_marker: { commit: sha(5002), who: 'Deployer', at: '2026-12-07T01:00:00Z', ref: '' } }),
            row(5003, 'Coupon rounding', 'web', 'Backend Dev 2', 'merged', b(13, 'landed', 'pass'), { kind: 'next', text: 'The staging deploy' }),
            row(5004, 'Returns page copy', 'docs', 'Docs Writer', 'merged', b(13, 'landed', 'pass'), { kind: 'hold', text: 'On hold', detail: 'Hold: "wait for the legal note" · DevOps' }, { hold: { task_id: 5004, reason: 'wait for the legal note', by: 'DevOps', at: '2026-12-07T02:00:00Z' } }),
            row(5005, 'Search by order number', 'web', 'Backend Dev', 'approved', b(14, 'testing', 'testing'), { kind: 'gate', text: 'Gate run', detail: 'batch 14 is testing' }),
            row(5006, 'Address form labels', 'web', 'Frontend Dev', 'sent_back', null, { kind: 'author', text: 'Its author', detail: 'fails the form test' }, { sent_back: { reason: 'fails the form test', by: 'DevOps', at: '2026-12-07T02:00:00Z' }, place: null }),
            row(5007, 'Old invoice import', 'web', 'Backend Dev 2', 'unknown', null, { kind: 'unknown', text: 'Git could not place it' }, { approved_head: '', landed: { state: 'unknown', error: 'Git could not place it' } })];
        const counts = [{ key: 'approved', word: 'Approved', count: 1 }, { key: 'merged', word: 'Merged', count: 2 }, { key: 'staging', word: 'Staging', count: 2 }, { key: 'production', word: 'Production', count: 0 }];
        const oks = [{ stage: 'production', word: 'Production', from_word: 'Staging', batch: 12, changes: 2, gate: 'pass', asked_by: 'DevOps', asked_at: '2026-12-07T03:00:00Z', since: new Date(Date.now() - 3 * 3600e3).toISOString(), ask_board: 'web', ask_id: 77, approve_button: 5, deny_button: 6 }];
        const body = { queue: { id: 1, name: 'Shop web', definition: { description: '', columns: {}, stages: {} }, stages, repository: { name: 'shop-web', branch: 'main', available: true, reason: '' } }, queues: [{ id: 1, name: 'Shop web' }], next_version: '',
            releases: [], stage_counts: counts, stage_oks: oks, rows, capped: false };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; })();`;
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'queue-merges-steps');
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: MOCK });
        for (const [width, theme] of [[1280, 'light'], [390, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width, height: width === 390 ? 2600 : 1100, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=merges' }); await Page.loadEventFired(); await coralReady(ev); await setTheme(ev, theme);
            await waitFor(`/Checkout retries/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'the Merges list', 15000);
            await shot(`${width}-${theme}-1-steps`);
            const tiles = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-tile')].filter(n => n.getClientRects().length).map(n => [...n.children].map(c => c.textContent.trim()).join('|'))`);
            check(JSON.stringify(tiles) === JSON.stringify(['2|Approved|a review approved it', '2|Merged|commit or its patch is on main', '2|Staging|marker from the deploy script: staging', '0|Production|marker from the deploy script: production', '1|Unknown|git could not place it']), `${width} ${theme}: the strip reads Approved, Merged, Staging, Production`, tiles);
            const steps = await ev(`[...document.querySelectorAll('.queue-merges .queue-merge-arrow')].filter(n => n.getClientRects().length).map(n => n.querySelector('small')?.textContent || '')`);
            check(JSON.stringify(steps.slice(0, 3)) === JSON.stringify(['Gate run', 'none', 'Your OK']), `${width} ${theme}: the step a move needs sits on the arrow before the stage`, steps);
            const banner = await ev(`(document.querySelector('.queue-merge-ok')?.textContent || '').replace(/\\s+/g, ' ')`);
            check(/Needs your OK: Staging to Production\s*2 changes · batch 12 passed its gate run · on staging since .+ · asked by DevOps/.test(banner) && /Approve/.test(banner) && /Hold/.test(banner), `${width} ${theme}: the OK is one banner with Approve and Hold`, banner);
            const body = await ev(`document.querySelector('#queue-tab-body').textContent.replace(/\\s+/g, ' ')`);
            check(/Your OK\s*asked by DevOps/.test(body) && /The staging deploy/.test(body) && /Gate run\s*batch 14 is testing/.test(body) && /On hold\s*Hold: "wait for the legal note" · DevOps/.test(body) && /Its author\s*fails the form test/.test(body), `${width} ${theme}: every row says what it waits on, a hold says why and by whom`);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${width} ${theme}: no sideways overflow`);
        }
        await ev(`[...document.querySelectorAll('.queue-merge-ok button')].find(b => b.textContent === 'Approve').click()`);
        await waitFor(`window.__claims.length === 1`, 'the claim', 5000);
        check((await ev(`window.__claims[0]`)) === '/api/board/web/asks/77/buttons/5/claim', 'Approve claims the question\'s Approve button');
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
