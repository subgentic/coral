// Task #24845 (spec #24830 section 4.1, slice 10, its Spend mock): a used-up budget holds new work and asks the Operator. The view shows the meter as "now: new work waits · you were asked", the mock's
// Needs you bar (what waits, when the budget starts again, and the answers the definition offers), and the held agent as a Waiting row naming its task and budget. Answering in the view claims the same
// button as in Needs you. An Orchestrator's queue that holds new work says it waits for the Operator's approval. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

const today = { key: '2026-12-09', word: 'today' };
const stages = [{ key: 'running' }, { key: 'told', at: 80, do: 'tell_orchestrator' }, { key: 'waiting', at: 100, do: 'hold_new_work' }, { key: 'asked', at: 100, do: 'ask_operator', offer: [{ add: 500000 }, 'wait'] }];
const meters = [
    { name: 'Everything', scope: 'all', scope_kind: 'all', per: 'day', amount: 8000000, unit: 'tokens', used: 6200000, share: 77, stage: 'running', next: stages[1], period: today, boards: ['Docs', 'Web app'] },
    { name: 'Web app team', scope: { team: 'Web app' }, scope_kind: 'team', per: 'day', amount: 3000000, unit: 'tokens', used: 2900000, share: 96, stage: 'told', next: stages[2], period: today, boards: ['Web app'], told: ['Web app'] },
    { name: 'QA Engineer', scope: { agent: 'QA Engineer', team: 'Web app' }, scope_kind: 'agent', per: 'day', amount: 1000000, unit: 'tokens', used: 1000000, share: 100, stage: 'asked', period: today, boards: ['Web app'], told: ['Web app'],
        ask: { board: 'Web app', message_id: 41, buttons: [{ id: 7, label: 'Add 500K for today' }, { id: 8, label: 'Let it wait' }] } }];
const budgets = meters.map(m => ({ name: m.name, scope: m.scope, per: m.per, amount: m.amount, unit: m.unit }));
const DAILY = { name: 'Daily budgets', description: 'Model tokens per day. New work waits as a budget fills. A turn that is running is never cut off.', teams: [], movers: [], words: {}, budgets, stages, reset: 'period', pending: false, meters,
    records: [{ id: 3, queue: 'Daily budgets', budget: 'QA Engineer', kind: 'held', period: '2026-12-09', board: 'Web app', amount: 31, what: 'QA Engineer', at: '2026-12-09T14:46:00Z' }], not_counted: [{ who: 'Research Scout', team: 'Web app', type: 'gemini' }] };
const PENDING = { name: 'Web holds', description: '', budgets: [budgets[1]], stages, reset: 'period', pending: true,
    meters: [Object.assign({}, meters[1], { pending: true, share: 96, stage: 'told', next: stages[2] })], held: [] };

const STUB = `(() => { const real = window.fetch.bind(window), ago = m => new Date(Date.now() - m * 60000).toISOString();
    const held = () => [
        ...(window.__added ? [] : [{ who: 'QA Engineer', team: 'Web app', state: 'waiting', budget: 'QA Engineer', word: 'today', task_id: 31, what: 'Task "Run the full browser suite"', since: ago(14) }]),
        { who: 'Docs Writer', team: 'Docs', state: 'provider_limit', what: 'Waiting for its model provider\\'s limit to reset', reset_at: new Date(Date.now() + 7200000).toISOString(), since: ago(65) }];
    const base = ${JSON.stringify(DAILY)}, pending = ${JSON.stringify(PENDING)};
    const daily = () => { const d = JSON.parse(JSON.stringify(base)); d.held = held();
        if (window.__added) { const qa = d.meters[2]; delete qa.ask; Object.assign(qa, { added: 500000, share: 66, stage: 'running', next: d.stages[1] }); }
        return d; };
    const answers = () => ({ '/api/resources': { resources: [{ name: 'heavy', slots: 3, members: ['mac-heavy', 'mini', 'epoch'], description: 'Heavy runs.', holders: [], queue: [] }] },
        '/api/merges/queues': { queues: [{ id: 1, name: 'Shop web' }] },
        '/api/spend-queues': { queues: [Object.assign(daily(), { records: undefined, not_counted: undefined }), pending] },
        '/api/spend-queues/Daily budgets': daily(), '/api/spend-queues/Web holds': pending });
    window.__clicks = [];
    window.fetch = (u, o = {}) => {
        const path = decodeURIComponent(new URL(String(u), location.origin).pathname), a = answers();
        if (o.method === 'POST' && /^\\/api\\/board\\/[^/]+\\/asks\\/\\d+\\/buttons\\/\\d+\\/claim$/.test(path)) {
            window.__clicks.push(path); if (path.endsWith('/7/claim')) window.__added = true;
            return Promise.resolve(new Response(JSON.stringify({ ok: true, ran: true, result: path.endsWith('/7/claim') ? 'added' : 'waits' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        if (a[path] && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(a[path]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real(u, o);
    };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'queue-spend-hold');
    const open = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev); await waitFor(`!!document.querySelector('#queue-tab-body > h2')`, 'Queues drawn', 10000); };
    const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)})?.textContent || '').replace(/\\s+/g, ' ').trim()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            await ev(`window.__added = false; true`);
            await open('/queue?spend=Daily%20budgets');
            await waitFor(`document.querySelectorAll('#queue-tab-body .queue-spend-meter').length === 3 && !!document.querySelector('#queue-tab-body .queue-spend-ask')`, w + ': the budgets and the Needs you bar', 10000);
            const feet = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-meter-f')].map(x => x.textContent)`);
            assert.deepEqual(feet, ['6.2M tokens of 8M · 77%next: tell the Orchestrators at 80%', '2.9M tokens of 3M · 96%now: the Orchestrators were told (Web app) · next: new work waits at 100%', '1.0M tokens of 1M · 100%now: new work waits · you were asked'], 'each budget as the mock words it');
            assert.equal(await text('#queue-tab-body .queue-spend-ask-text b'), 'Needs you: QA Engineer reached its budget for today');
            assert.equal(await text('#queue-tab-body .queue-spend-ask-text span'), 'Its next task, "Run the full browser suite", is waiting. The budget starts again at midnight.');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-ask button')].map(b => [b.textContent, b.classList.contains('btn-primary')])`), [['Add 500K for today', true], ['Let it wait', false]], 'the offers, the first one primary as in the mock');
            const order = await ev(`[...document.querySelector('#queue-tab-body').children].map(c => c.className.split(' ')[0])`);
            assert.ok(order.indexOf('queue-spend-ask') === order.indexOf('queue-spend-meters') + 1, 'the bar comes right under the meters: ' + order);
            const cells = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-held tbody tr')].filter(r => r.getClientRects().length).map(r => [...r.cells].filter(c => c.getClientRects().length && c.textContent).map(c => c.textContent))`);
            assert.deepEqual(cells[0], ['QA EngineerWeb app', 'Task "Run the full browser suite"', 'Waiting', 'QA Engineer · today', '14 min'], 'the held agent: its task, Waiting, the budget that holds it');
            assert.equal(cells[1][2], 'Provider limit', 'the provider limit stays beside it, not a Coral budget');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-held .chip-tag')].filter(t => t.getClientRects().length).map(t => [t.textContent, getComputedStyle(t).backgroundColor !== 'rgba(0, 0, 0, 0)'])`), [['Waiting', true], ['Provider limit', false]], 'Waiting is amber as in the mock; the provider limit is the plain tag');
            assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, w + ': no sideways page scroll');
            if (mobile) {
                const box = await ev(`(() => { const r = document.querySelector('#queue-tab-body .queue-spend-ask').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; })()`);
                assert.ok(box[0] >= 0 && box[1] <= 390, '390: the bar fits the screen: ' + box);
            }
            await ev(framesJs(2));
            await shot(`hold-${w}`);

            await ev(`document.getElementById('queue-spend-tab-rules').click(); true`);
            await waitFor(`!!document.querySelector('#queue-spend-panel .queue-spend-rules')`, 'Rules', 6000);
            const rules = await text('#queue-spend-panel');
            assert.match(rules, /At 100%: new work waits\. An agent in the budget's scope is refused its next task/);
            assert.match(rules, /At 100%: you are asked in Needs you, once per budget and period: add 500K, or let it wait\./);
            await ev(`document.getElementById('queue-spend-tab-held').click(); true`);

            await ev(`document.querySelector('#queue-tab-body .queue-spend-ask button').click(); true`);
            await waitFor(`window.__clicks.length === 1 && !document.querySelector('#queue-tab-body .queue-spend-ask')`, w + ': the answer is taken and the bar goes', 10000);
            assert.deepEqual(await ev(`window.__clicks.splice(0)`), ['/api/board/Web app/asks/41/buttons/7/claim'], 'the same claim of the same button as in Needs you');
            await waitFor(`[...document.querySelectorAll('#queue-tab-body .queue-spend-meter-f')][2]?.textContent.includes('500K added')`, 'the meter counts what was added', 6000);
            assert.equal(await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-meter-f')][2].textContent`), '1.0M tokens of 1.5M · 66% · 500K added todaynext: tell the Orchestrators at 80%');
            assert.equal(await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-held tbody tr')].filter(r => r.getClientRects().length && r.textContent.includes('Waiting') && !r.textContent.includes('provider')).length`), 0, 'nothing waits on a budget with room');

            await open('/queue?spend=Web%20holds');
            await waitFor(`document.querySelector('#queue-tab-body > h2')?.textContent === 'Web holds' && !!document.querySelector('#queue-tab-body .queue-spend-pending')`, w + ': a queue waiting for approval', 10000);
            assert.equal(await text('#queue-tab-body .queue-spend-pending'), 'This queue waits for your approval in Needs you: until then it tells the Orchestrators, and holds and asks nothing.');
            assert.equal(await ev(`document.querySelector('#queue-tab-body .queue-spend-meter-f').textContent`), '2.9M tokens of 3M · 96%now: the Orchestrators were told (Web app) · next: new work waits at 100%, once you approve it');
            assert.equal(await ev(`!!document.querySelector('#queue-tab-body .queue-spend-ask')`), false, 'no question about a budget that holds nothing yet');
        }
        console.log('PASS queue_spend_hold: new work waits, the Needs you bar and its answers, the Waiting row, an added amount, an Orchestrator\'s queue waiting for approval, 1280 and 390');
    } catch (e) { console.error(e); process.exitCode = 1; } finally { await client.close(); }
})();
