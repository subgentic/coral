// Task #24844 (spec #24830 section 4, slice 9, its Spend mock): the Queues sidebar has a Spend section once a budget exists, each spend queue with how many budgets it has; a queue's view shows each
// budget as a meter (used of the amount, its share, what is next or what happened), then Held and slowed (an agent waiting for its provider's limit, not a Coral budget), Rules, Records and the
// Definition. Agents whose program reports no usage are named under the table, never shown as zero. No budget means no Spend section. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

const meters = [
    { name: 'Everything', scope: 'all', scope_kind: 'all', per: 'day', amount: 8000000, unit: 'tokens', used: 6200000, share: 77, stage: 'running', next: { key: 'told', at: 80, do: 'tell_orchestrator' }, period: { key: '2026-12-09', word: 'today' }, boards: ['Docs', 'Web app'] },
    { name: 'Web app team', scope: { team: 'Web app' }, scope_kind: 'team', per: 'day', amount: 3000000, unit: 'tokens', used: 2900000, share: 96, stage: 'told', period: { key: '2026-12-09', word: 'today' }, boards: ['Web app'], told: ['Web app'] },
    { name: 'QA Engineer', scope: { agent: 'QA Engineer', team: 'Web app' }, scope_kind: 'agent', per: 'day', amount: 1000000, unit: 'tokens', used: 1000000, share: 100, stage: 'told', period: { key: '2026-12-09', word: 'today' }, boards: ['Web app'], told: ['Web app'] }];
const stages = [{ key: 'running' }, { key: 'told', at: 80, do: 'tell_orchestrator' }];
const budgets = meters.map(m => ({ name: m.name, scope: m.scope, per: m.per, amount: m.amount, unit: m.unit }));
const DAILY = { name: 'Daily budgets', description: 'Model tokens per day. The Orchestrators are told as a budget fills.', teams: [], movers: [], words: {}, budgets, stages, reset: 'period', meters,
    records: [{ id: 2, queue: 'Daily budgets', budget: 'QA Engineer', kind: 'told', period: '2026-12-09', board: 'Web app', amount: 820000, at: '2026-12-09T13:40:00Z' }, { id: 1, queue: 'Daily budgets', budget: 'Web app team', kind: 'told', period: '2026-12-09', board: 'Web app', amount: 2450000, at: '2026-12-09T11:02:00Z' }],
    not_counted: [{ who: 'Research Scout', team: 'Web app', type: 'gemini' }] };
const PAID = { name: 'Paid APIs', description: '', budgets: [{ name: 'Images', scope: 'all', per: 'month', amount: 50, unit: 'usd' }, { name: 'Search', scope: 'all', per: 'month', amount: 20, unit: 'usd' }], stages, reset: 'period', meters: [], held: [] };

const STUB = `(() => { const real = window.fetch.bind(window), ago = m => new Date(Date.now() - m * 60000).toISOString();
    const held = [{ who: 'Docs Writer', team: 'Docs', state: 'provider_limit', what: 'Waiting for its model provider\\'s limit to reset', reset_at: new Date(Date.now() + 7200000).toISOString(), since: ago(65) }];
    window.__resetAt = held[0].reset_at;
    const daily = Object.assign(${JSON.stringify(DAILY)}, { held }), paid = ${JSON.stringify(PAID)};
    const answers = () => ({ '/api/resources': { resources: [{ name: 'heavy', slots: 3, members: ['mac-heavy', 'mini', 'epoch'], description: 'Heavy runs.', holders: [], queue: [] }] },
        '/api/merges/queues': { queues: [{ id: 1, name: 'Shop web' }] },
        '/api/spend-queues': { queues: window.__noBudgets ? [] : [Object.assign({}, daily, { records: undefined, not_counted: undefined }), paid] },
        '/api/spend-queues/Daily budgets': daily, '/api/spend-queues/Paid APIs': paid });
    window.__spendReads = [];
    window.fetch = (u, o = {}) => {
        const path = decodeURIComponent(new URL(String(u), location.origin).pathname), a = answers();
        if (path.startsWith('/api/spend-queues')) window.__spendReads.push(path);
        if (a[path] && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(a[path]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real(u, o);
    };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'queue-spend');
    const open = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev); await waitFor(`!!document.querySelector('#queue-tab-body h2')`, 'Queues drawn', 10000); };
    const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)})?.textContent || '').replace(/\\s+/g, ' ').trim()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            const nav = mobile ? '#queue-tab-body > .view-list' : '#queue-nav-list';
            await open('/queue');
            await waitFor(`document.querySelectorAll('${nav} button[data-key^="spend:"]').length === 2`, w + ': the two spend queues listed', 10000);
            assert.deepEqual(await ev(`[...document.querySelectorAll('${nav} button[data-key]')].map(b => b.dataset.key)`), ['resource:', 'resource:heavy', 'deploy:1', 'spend:Daily budgets', 'spend:Paid APIs'], 'Spend comes after Resources and Deploys');
            if (!mobile) {
                assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-nav-list .view-list-title')].map(h => h.textContent)`), ['Resources', 'Deploys', 'Spend'], 'a Spend section');
                assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-nav-list button[data-key^="spend:"] .view-list-sub')].map(h => h.textContent)`), ['3 budgets', '2 budgets'], 'how many budgets, under the name');
                assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-nav-list button[data-key^="spend:"] .view-list-icon')].map(i => i.dataset.icon)`), ['insights', 'insights'], 'each spend queue has an icon the bundled icon font has (material-icons.names.txt), as Resources and Deploys do');
                assert.match(await text(`#queue-nav-list button[data-key="spend:Daily budgets"]`), /1 waiting/, 'the agent waiting for its provider is counted');
            }
            await ev(`document.querySelector('${nav} button[data-key="spend:Daily budgets"]').click(); true`);
            await waitFor(`location.search === '?spend=Daily%20budgets' && document.querySelectorAll('#queue-tab-body .queue-spend-meter').length === 3 && !!document.querySelector('#queue-tab-body .queue-spend-held tbody tr')`, w + ': the budgets and their address', 10000);
            assert.equal(await text('#queue-tab-body h2'), 'Daily budgets');
            assert.equal(await text('#queue-tab-body > .queue-tab-desc'), 'Spend · Model tokens per day. The Orchestrators are told as a budget fills.');
            const m = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-meter')].map(x => [x.querySelector('.queue-spend-meter-h').textContent, x.querySelector('.queue-spend-meter-f').textContent, x.querySelector('.queue-spend-fill').className.replace('queue-spend-fill ', ''), x.querySelector('.queue-spend-fill').style.width, x.querySelector('[role=meter]').getAttribute('aria-valuenow')])`);
            assert.deepEqual(m, [
                ['Everythingall teams · today', '6.2M tokens of 8M · 77%next: tell the Orchestrators at 80%', 'queue-spend-ok', '77%', '77'],
                ['Web app teamteam · today', '2.9M tokens of 3M · 96%now: the Orchestrators were told (Web app)', 'queue-spend-hot', '96%', '96'],
                ['QA Engineeragent · today', '1.0M tokens of 1M · 100%now: the Orchestrators were told (Web app)', 'queue-spend-full', '100%', '100']], 'each budget as the mock draws it');
            const cells = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-held tbody tr')].filter(r => r.getClientRects().length).map(r => [...r.cells].filter(c => c.getClientRects().length && c.textContent).map(c => c.textContent))`);
            const resetClock = await ev(`new Date(window.__resetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })`);
            assert.deepEqual(cells, [['Docs WriterDocs', `Waiting for its model provider's limit to reset at ${resetClock}`, 'Provider limit', 'not a Coral budget', '1 h 5 min']], 'the held agent and its reset, not a Coral budget');
            assert.equal(await text('#queue-tab-body .queue-spend-foot'), 'Not counted: Research Scout (its agent program reports no usage to Coral).', 'said plainly, not in a tooltip');
            assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, w + ': no sideways page scroll');
            if (mobile) {
                assert.equal(await ev(`document.querySelector('#queue-tab-body .queue-spend-held .dt-box').classList.contains('dt-folded')`), true, '390: the table folds to cards (data_table, fold labeled)');
                assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-held tbody td')].filter(c => c.getClientRects().length).map(c => getComputedStyle(c, '::before').content).filter(x => x && x !== 'none')`), ['"What is held"', '"State"', '"Budget"', '"Since"'], '390: under the name, each cell carries its label');
                const lefts = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-meter')].map(x => Math.round(x.getBoundingClientRect().left))`);
                assert.equal(new Set(lefts).size, 1, '390: the meters stack: ' + lefts);
            } else {
                const tops = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-meter')].map(x => Math.round(x.getBoundingClientRect().top))`);
                assert.equal(new Set(tops).size, 1, '1280: three meters in one row: ' + tops);
            }
            await ev(framesJs(2));
            await shot(`spend-${w}`);

            // the tabs, by keyboard
            await ev(`document.getElementById('queue-spend-tab-held').focus(); true`);
            await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
            await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
            await waitFor(`document.getElementById('queue-spend-tab-rules')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('#queue-spend-panel .queue-spend-rules')`, 'Right opens Rules', 6000);
            assert.equal(await ev(`document.activeElement?.id`), 'queue-spend-tab-rules', 'the keyboard stays on the tab');
            assert.match(await text('#queue-spend-panel'), /At 80%: the Orchestrators of each team the budget covers are told on their board, once per budget and period\./);
            await ev(`document.getElementById('queue-spend-tab-records').click(); true`);
            await waitFor(`!!document.querySelector('#queue-spend-panel table')`, 'Records', 6000);
            assert.match(await text('#queue-spend-panel'), /Told Web app at 820K.*QA Engineer.*Told Web app at 2\.5M.*Web app team/); // what happened, then the budget (task #24846: a phone keeps the What column)
            await ev(`document.getElementById('queue-spend-tab-definition').click(); true`);
            await waitFor(`!!document.querySelector('#queue-spend-panel .queue-spend-def')`, 'Definition', 6000);
            const def = JSON.parse(await ev(`document.querySelector('#queue-spend-panel .queue-spend-def').textContent`));
            assert.deepEqual(def.limits.budgets[1], { name: 'Web app team', scope: { team: 'Web app' }, per: 'day', amount: 3000000, unit: 'tokens' });
            assert.deepEqual(def.done, { reset: 'period' });
            if (!mobile) await shot(`spend-definition-${w}`);

            await Page.reload(); await Page.loadEventFired(); await install(); await coralReady(ev);
            await waitFor(`document.querySelector('#queue-tab-body h2')?.textContent === 'Daily budgets' && document.querySelectorAll('#queue-tab-body .queue-spend-meter').length === 3`, w + ': reload keeps the Spend queue', 10000);
            await ev(`document.querySelector('${nav} button[data-key="spend:Paid APIs"]').click(); true`);
            await waitFor(`location.search === '?spend=Paid%20APIs' && document.querySelector('#queue-tab-body h2')?.textContent === 'Paid APIs'`, 'another spend queue', 10000);
        }

        // no budget: no Spend section, and the resources read as before
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.addScriptToEvaluateOnNewDocument({ source: 'window.__noBudgets = true;' });
        await open('/queue');
        await waitFor(`document.querySelectorAll('#queue-nav-list button[data-key="deploy:1"]').length === 1 && window.__spendReads.includes('/api/spend-queues')`, 'the list read', 10000);
        await ev(framesJs(2));
        assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-nav-list .view-list-title')].map(h => h.textContent)`), ['Resources', 'Deploys'], 'no budget: no Spend section');
        console.log('PASS queue_spend: a Spend section, three meters, the held agent, Not counted, Rules, Records, Definition, keyboard, reload, 1280 and 390, none without a budget');
    } catch (e) { console.error(e); process.exitCode = 1; } finally { await client.close(); }
})();
