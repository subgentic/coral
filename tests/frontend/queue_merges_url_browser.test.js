// Task #24843 (Queues slice 13): a Deploys stage read from the service itself. The Merges view draws the url stage as the approved mock 9 does ("Production · health URL names the version"), each row's
// proof says what the service runs, and an address that waits for the Operator says so on the page; the Needs you row asks for the exact address with Approve and Deny, one click each.
// /api/merges and /api/operator-asks are answered from the page in the server's shapes (the Go tests TestURLCheck* read the real ones); isolated runner server, no agent launched. 1280 light and 390 dark.
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const { BASE } = require('./test_base');
const shotFactory = require('./helpers/scene_shots');
const URL_ = 'https://shop.example/version';
const MOCK = `(() => { const old = window.fetch.bind(window);
    const row = (id, title, stage, value, landed, error) => ({ task_id: id, title, board: 'team-a', author: 'Builder', reviewers: [{ name: 'Reviewer', verdict: 'approved', at: '2026-12-05T12:00:00Z' }], approved_at: '2026-12-05T12:00:00Z',
        approved_head: (String(id) + 'abcdef0123456789').repeat(4).slice(0, 40), landed: { state: landed, error: '' }, release: { state: 'none' }, batch: null, place: id - 3000, base: '', sent_back: null, requested_by: { name: 'Builder', operator: false }, stage, stage_value: value, stage_error: error || '' });
    window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href).pathname; if (p !== '/api/merges') return old(u, o);
        const pending = !!window.__pending, why = 'the address waits for the Operator\\'s approval in Needs you';
        const rows = pending ? [row(3001, 'Checkout retries', 'unknown', '', 'yes', why), row(3002, 'Cart badge count', 'unknown', '', 'yes', why), row(3003, 'Coupon rounding', 'unknown', '', 'yes', why), row(3004, 'Search by order number', 'approved', '', 'no')]
            : [row(3001, 'Checkout retries', 'production', 'v1.4.2', 'yes'), row(3002, 'Cart badge count', 'production', 'v1.4.2', 'yes'), row(3003, 'Coupon rounding', 'merged', '', 'yes'), row(3004, 'Search by order number', 'approved', '', 'no')];
        const stages = [{ key: 'approved', word: 'Approved' }, { key: 'merged', word: 'Merged', reached: { on_branch: 'main' } }, { key: 'production', word: 'Production', reached: { url: '${URL_}', holds: 'version' } }];
        const count = k => rows.filter(r => r.stage === k).length;
        const body = { queue: { id: 1, name: 'Shop web', definition: { description: '', columns: {}, stages: {} }, stages, repository: { name: 'shop-web', branch: 'main', available: true, reason: '' },
                url_checks: [pending ? { stage: 'production', url: '${URL_}', holds: 'version', state: 'pending', error: why } : { stage: 'production', url: '${URL_}', holds: 'version', state: 'approved', value: 'v1.4.2', read_at: '2026-12-07T10:00:00Z' }] },
            queues: [{ id: 1, name: 'Shop web' }], next_version: '', releases: [], stage_counts: stages.map(s => ({ key: s.key, word: s.word, count: count(s.key) })).concat(count('unknown') ? [{ key: 'unknown', word: 'Unknown', count: count('unknown') }] : []), rows, capped: false };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; })();`;
const WORDS = '@Operator [Coral] The merge queue "Shop web" (#1) waits for your approval of the address its stage "Production" reads:\n' + URL_ + '\nCoral will call it at most every 5 minutes and read the version it names, nothing else. Approve it only if you recognise this exact address. Deny: Coral never calls it.';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], check = (ok, name, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(name); };
    const shot = shotFactory(Page, 'queue-merges-url');
    const visible = sel => `[...document.querySelectorAll(${JSON.stringify(sel)})].filter(n => n.getClientRects().length)`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: MOCK });
        for (const [width, theme] of [[1280, 'light'], [390, 'dark']]) {
            const at = `${width} ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width, height: 800, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=merges' }); await Page.loadEventFired(); await coralReady(ev); await setTheme(ev, theme);
            await waitFor(`/Checkout retries/.test(document.querySelector('#queue-tab-body')?.textContent || '')`, 'the Merges list', 15000);
            await shot(`${width}-${theme}-1-production`);
            const tiles = await ev(`${visible('.queue-merges .queue-merge-tile')}.map(n => [...n.children].map(c => c.textContent.trim()).join('|'))`);
            check(JSON.stringify(tiles) === JSON.stringify(['1|Approved|a review approved it', '1|Merged|commit or its patch is on main', '2|Production|health URL names the version']), at + 'the url stage is drawn as mock 9: its count, its word, "health URL names the version"', tiles);
            const proof = await ev(`${visible('.queue-merges .queue-merge-stage')}.map(n => n.textContent.trim() + '|' + (n.parentElement.querySelector('.queue-merge-meta')?.textContent.trim() || ''))`);
            check(proof.filter(p => p === 'Production|Service runs v1.4.2').length === 2 && proof.includes('Merged|On main'), at + 'a row in production says what the service runs', proof);
            check(!(await ev(`document.querySelector('.queue-merges')?.textContent.includes('waits for your approval')`)), at + 'an approved address shows no waiting note');
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), at + 'no sideways overflow');

            await ev(`window.__pending = true; [...document.querySelectorAll('.queue-merges button')].find(b => b.textContent === 'Refresh').click(); true`);
            await waitFor(`${visible('.queue-merges .queue-merge-tile')}.some(n => /waits for your OK/.test(n.textContent))`, 'the pending address', 8000);
            await shot(`${width}-${theme}-2-address-waits`);
            const waiting = await ev(`${visible('.queue-merges .queue-merge-tile')}.map(n => [...n.children].map(c => c.textContent.trim()).join('|'))`);
            check(waiting[2] === '0|Production|health URL waits for your OK' && waiting[3] === '3|Unknown|a check could not place it', at + 'the tile says the address waits for the Operator, and the rows it cannot place are Unknown', waiting);
            const note = await ev(`[...document.querySelectorAll('.queue-merges .queue-tab-note')].map(n => n.textContent).join(' ')`);
            check(/Production: the address waits for your approval in Needs you; Coral calls it only after that\./.test(note), at + 'the page says why, in words', note);
            const why = await ev(`${visible('.queue-merges .queue-merge-stage')}.map(n => n.parentElement.querySelector('.queue-merge-meta')?.textContent.trim() || '')`);
            check(why.some(t => /waits for the Operator's approval/.test(t)), at + 'an Unknown row says why', why);
            await ev(`window.__pending = false; true`);

            // Needs you: the question names the exact address, with Approve and Deny that claim the server's buttons
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await setTheme(ev, theme);
            await ev(`(() => { window.__claims = []; window.__mode = 'approved'; const orig = window.fetch.bind(window);
                const ask = () => [{ board: 'team', kind: 'ask', id: 51, key: 51, asker: 'Coral', text: ${JSON.stringify(WORDS)}, buttons: [{ id: 9, label: 'Approve', action: 'approve-queue-address', arg: '1:0123456789abcdef', state: 'pending' }, { id: 10, label: 'Deny', action: 'deny-queue-address', arg: '1:0123456789abcdef', state: 'pending' }], at: '2026-12-07T01:00:00Z' }];
                window.__asks = ask(); window.__ask = ask;
                const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const url = String(u);
                    if (url === '/api/operator-asks') return json(window.__asks);
                    const m = url.match(/\\/asks\\/51\\/buttons\\/(\\d+)\\/claim$/);
                    if (m) { window.__claims.push(Number(m[1])); window.__asks = [];
                        if (window.__mode === 'changed') return json({ code: 'address_changed', message: 'the address changed since this question was filed: look at the new question' }, 409);
                        return json({ ok: true, ran: true, result: Number(m[1]) === 9 ? 'approved' : 'denied' }); }
                    return orig(u, o); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === 1 && !!document.querySelector('[data-check-action=approve]') && !!document.querySelector('[data-check-action=deny]')`, at + 'the address question with Approve and Deny', 10000);
            await shot(`${width}-${theme}-3-needs-you`);
            const row = await ev(`(() => { const r = document.querySelector('#group-table-view .nl-row'); return { text: r.textContent, script: !!r.querySelector('[data-check-script]'), label: r.querySelector('[data-check-action=approve]').getAttribute('aria-label'), buttons: [...r.querySelectorAll('button')].filter(b => /^(Approve|Deny)$/.test(b.textContent.trim())).length }; })()`);
            check(row.text.includes(URL_), at + 'the row names the exact address', row.text.slice(0, 240));
            check(row.buttons === 2, at + 'one Approve and one Deny, not drawn twice', row.buttons);
            check(!row.script && /address a Deploys stage reads/.test(row.label), at + 'no Script button; the button says what it approves', row);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), at + 'no sideways overflow in Needs you');
            await ev(`document.querySelector('[data-check-action=approve]').click(); true`);
            await waitFor(`window.__claims.length === 1`, at + 'the claim was sent', 8000);
            check(JSON.stringify(await ev(`window.__claims`)) === '[9]', at + 'Approve claimed the Approve button, once');
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === 0`, at + 'the answered row leaves Needs you', 8000);
            await ev(`window.__claims = []; window.__mode = 'changed'; window.__asks = window.__ask(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
            await waitFor(`document.querySelector('[data-check-action=deny]')`, at + 'the row is back', 8000);
            await ev(`document.querySelector('[data-check-action=deny]').click(); true`);
            await waitFor(`window.__claims.length === 1 && document.querySelectorAll('#group-table-view .nl-row').length === 0`, at + 'a changed address leaves no stale button', 8000);
            check(JSON.stringify(await ev(`window.__claims`)) === '[10]', at + 'Deny claimed the Deny button');
        }
    } finally { await client.close(); }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
