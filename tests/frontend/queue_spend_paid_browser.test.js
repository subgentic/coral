// Task #24846 (spec #24830 section 4.2, slice 11, its Spend mock and sidebar's "Paid APIs"): a spend queue of paid API calls. Each dollar budget's meter says how much of what it used was paid calls, the
// Rules name each priced command (a budget's match) and how an agent records a call (coral-board queues spend), the Records list each paid call with who made it and what for, and the Definition keeps the
// match. A budget a paid call used up holds new work as slice 10 does. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

const month = { key: '2026-12', word: 'this month' }, today = { key: '2026-12-09', word: 'today' };
const stages = [{ key: 'running' }, { key: 'told', at: 80, do: 'tell_orchestrator' }, { key: 'waiting', at: 100, do: 'hold_new_work' }];
const match = [{ words: 'curl api.images.example', amount: 0.04 }];
const meters = [
    { name: 'Web app team', scope: { team: 'Web app' }, scope_kind: 'team', per: 'day', amount: 20, unit: 'usd', used: 12.4, paid: 3.2, share: 62, stage: 'running', next: stages[1], period: today, boards: ['Web app'], match },
    { name: 'Everything', scope: 'all', scope_kind: 'all', per: 'month', amount: 100, unit: 'usd', used: 100.4, paid: 9.6, share: 100, stage: 'waiting', period: month, boards: ['Docs', 'Web app'], told: ['Docs', 'Web app'] }];
const budgets = meters.map(m => ({ name: m.name, scope: m.scope, per: m.per, amount: m.amount, unit: m.unit, ...(m.match ? { match: m.match } : {}) }));
const at = m => new Date(Date.UTC(2026, 11, 9, 14, m)).toISOString();
const PAID = { name: 'Paid APIs', description: 'Paid API calls, in dollars. A dollar budget counts model cost and paid calls.', teams: [], movers: [], words: {}, budgets, stages, reset: 'period', pending: false, meters,
    records: [
        { id: 9, queue: 'Paid APIs', budget: '', kind: 'paid', period: 'match', board: 'Web app', agent: 'QA Engineer', amount: 0.04, unit: 'usd', what: 'curl api.images.example', at: at(46) },
        { id: 8, queue: 'Paid APIs', budget: '', kind: 'paid', period: '', board: 'Web app', agent: 'Frontend Dev', amount: 0.4, unit: 'usd', what: 'image API', at: at(31) },
        { id: 7, queue: 'Paid APIs', budget: 'Everything', kind: 'told', period: '2026-12', board: 'Web app', amount: 80.2, at: at(2) }],
    held: [{ who: 'Docs Writer', team: 'Docs', state: 'waiting', budget: 'Everything', word: 'this month', task_id: 12, what: 'Task "Translate the pricing page"', since: '' }], not_counted: [] };

const STUB = `(() => { const real = window.fetch.bind(window);
    const paid = ${JSON.stringify(PAID)};
    paid.held[0].since = new Date(Date.now() - 22 * 60000).toISOString();
    const answers = { '/api/resources': { resources: [] }, '/api/merges/queues': { queues: [] },
        '/api/spend-queues': { queues: [Object.assign({}, paid, { records: undefined })] }, '/api/spend-queues/Paid APIs': paid };
    window.fetch = (u, o = {}) => {
        const path = decodeURIComponent(new URL(String(u), location.origin).pathname);
        if (answers[path] && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real(u, o);
    };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'queue-spend-paid');
    const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)})?.textContent || '').replace(/\\s+/g, ' ').trim()`);
    const tab = async (id, sel) => { await ev(`document.getElementById(${JSON.stringify(id)}).click(); true`); await waitFor(`!!document.querySelector('#queue-spend-panel ${sel}')`, id, 6000); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/queue?spend=Paid%20APIs' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await waitFor(`document.querySelector('#queue-tab-body > h2')?.textContent === 'Paid APIs' && document.querySelectorAll('#queue-tab-body .queue-spend-meter').length === 2`, w + ': the paid budgets', 10000);
            const feet = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-meter-f')].map(x => x.textContent)`);
            assert.deepEqual(feet, ['$12.40 of $20.00 · 62% · $3.20 in paid callsnext: tell the Orchestrators at 80%', '$100.40 of $100.00 · 100% · $9.60 in paid callsnow: new work waits'], 'each dollar budget says what paid calls made of it');
            const cells = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-held tbody tr')].filter(r => r.getClientRects().length).map(r => [...r.cells].filter(c => c.getClientRects().length && c.textContent).map(c => c.textContent))`);
            assert.deepEqual(cells[0].slice(1, 4), ['Task "Translate the pricing page"', 'Waiting', 'Everything · this month'], 'a budget paid calls used up holds new work as any other');
            assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, w + ': no sideways page scroll');
            await ev(framesJs(2));
            await shot(`meters-${w}`);

            await tab('queue-spend-tab-rules', '.queue-spend-rules');
            const rules = await text('#queue-spend-panel');
            assert.match(rules, /A command with "curl api\.images\.example" counts an estimated \$0\.04 in Web app team before it runs, and is held when that budget is used up\./);
            assert.match(rules, /An agent records a paid call with coral-board queues spend "Paid APIs" --amount 0\.40 --unit usd --what "image API"; with --wait it asks first and waits for room\./);
            await tab('queue-spend-tab-records', 'table');
            const recs = await ev(`[...document.querySelectorAll('#queue-spend-panel tbody tr')].map(r => [...r.cells].filter(c => c.getClientRects().length && c.textContent).map(c => c.textContent))`);
            assert.deepEqual(recs.slice(0, 2).map(r => r.find(c => c.startsWith('Paid call'))), ['Paid call (an estimate): $0.04 for curl api.images.example, by QA Engineer (Web app)', 'Paid call: $0.40 for image API, by Frontend Dev (Web app)'], w + ': each paid call is shown: what for, who, and its team');
            assert.ok(recs[2].includes('Told Web app at $80.20'), 'a notice on a dollar budget is said in dollars: ' + recs[2]);
            assert.equal(await ev(`[...document.querySelectorAll('#queue-spend-panel tbody tr td:first-child')].every(c => c.scrollWidth <= c.clientWidth + 1)`), true, w + ': what happened is never cut');
            assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, w + ': the records fit');
            await ev(framesJs(2));
            await shot(`records-${w}`);
            await tab('queue-spend-tab-definition', '.queue-spend-def');
            const def = JSON.parse(await ev(`document.querySelector('#queue-spend-panel .queue-spend-def').textContent`));
            assert.deepEqual(def.limits.budgets[0].match, match, 'the definition keeps the priced command');
            assert.equal(def.limits.budgets[1].match, undefined);
            await tab('queue-spend-tab-held', '.queue-spend-held');
        }
        console.log('PASS queue_spend_paid: paid calls in each dollar meter, the priced command and queues spend in Rules, each paid call in Records, the match in the Definition, 1280 and 390');
    } catch (e) { console.error(e); process.exitCode = 1; } finally { await client.close(); }
})();
