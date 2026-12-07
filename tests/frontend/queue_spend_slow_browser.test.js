// Task #24847 (spec #24830 section 4.1, slice 12, its Spend mock): cheaper_model, so work slows before it stops. The mock's Daily budgets: the Web app team's meter says "now: new tasks start on the
// cheaper model", Held and slowed lists Frontend Dev as Cheaper model (switched) and Backend Dev as Cheaper model next (its running task finishes first), each as the mock's blue pill beside the
// amber Waiting; Rules say which model each kind of agent moves to and when it goes back; Records say each switch. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

const today = { key: '2026-12-09', word: 'today' };
const stages = [{ key: 'running' }, { key: 'told', at: 80, do: 'tell_orchestrator' }, { key: 'slowed', at: 90, do: 'cheaper_model', model: { claude: 'claude-haiku-5-5', codex: 'gpt-5-mini' } },
    { key: 'waiting', at: 100, do: 'hold_new_work' }, { key: 'asked', at: 100, do: 'ask_operator', offer: [{ add: 500000 }, 'wait'] }];
const meters = [
    { name: 'Everything', scope: 'all', scope_kind: 'all', per: 'day', amount: 8000000, unit: 'tokens', used: 6200000, share: 78, stage: 'running', next: stages[1], period: today, boards: ['Docs', 'Web app'] },
    { name: 'Web app team', scope: { team: 'Web app' }, scope_kind: 'team', per: 'day', amount: 3000000, unit: 'tokens', used: 2900000, share: 97, stage: 'slowed', next: stages[3], period: today, boards: ['Web app'], told: ['Web app'] },
    { name: 'QA Engineer', scope: { agent: 'QA Engineer', team: 'Web app' }, scope_kind: 'agent', per: 'day', amount: 1000000, unit: 'tokens', used: 1000000, share: 100, stage: 'asked', period: today, boards: ['Web app'], told: ['Web app'],
        ask: { board: 'Web app', message_id: 41, buttons: [{ id: 7, label: 'Add 500K for today' }, { id: 8, label: 'Let it wait' }] } }];
const budgets = meters.map(m => ({ name: m.name, scope: m.scope, per: m.per, amount: m.amount, unit: m.unit }));
const at = m => new Date(Date.UTC(2026, 11, 9, 14, m)).toISOString();
const DAILY = { name: 'Daily budgets', description: 'Model tokens per day. New work slows down, then waits, as a budget fills. A turn that is running is never cut off.', teams: [], movers: [], words: {}, budgets, stages, reset: 'period', pending: false, meters,
    records: [
        { id: 6, queue: 'Daily budgets', budget: 'Web app team', kind: 'slowed', period: '2026-12-09', board: 'Web app', agent: 'Frontend Dev', what: 'gpt-5', model: 'gpt-5-mini', at: at(19) },
        { id: 5, queue: 'Daily budgets', budget: 'Web app team', kind: 'restored', period: '2026-12-08', board: 'Web app', agent: 'Frontend Dev', what: 'gpt-5', model: 'gpt-5-mini', at: at(1) }],
    not_counted: [{ who: 'Research Scout', team: 'Web app', type: 'gemini' }] };

const STUB = `(() => { const real = window.fetch.bind(window), ago = m => new Date(Date.now() - m * 60000).toISOString();
    const d = ${JSON.stringify(DAILY)};
    d.held = [{ who: 'QA Engineer', team: 'Web app', state: 'waiting', budget: 'QA Engineer', word: 'today', task_id: 31, what: 'Task "Run the full browser suite"', since: ago(14) },
        { who: 'Frontend Dev', team: 'Web app', state: 'slowed', budget: 'Web app team', word: 'today', what: 'Its next task starts on the cheaper model', model: 'gpt-5-mini', since: ago(41) },
        { who: 'Backend Dev', team: 'Web app', state: 'slowed_next', budget: 'Web app team', word: 'today', what: 'Nothing yet: its running task finishes first', model: 'claude-haiku-5-5', since: ago(41) },
        { who: 'Docs Writer', team: 'Docs', state: 'provider_limit', what: 'Waiting for its model provider\\'s limit to reset', reset_at: new Date(Date.now() + 7200000).toISOString(), since: ago(65) }];
    const answers = { '/api/resources': { resources: [] }, '/api/merges/queues': { queues: [] },
        '/api/spend-queues': { queues: [Object.assign({}, d, { records: undefined, not_counted: undefined })] }, '/api/spend-queues/Daily budgets': d };
    window.fetch = (u, o = {}) => {
        const path = decodeURIComponent(new URL(String(u), location.origin).pathname);
        if (answers[path] && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real(u, o);
    };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'queue-spend-slow');
    const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)})?.textContent || '').replace(/\\s+/g, ' ').trim()`);
    const tab = async (id, sel) => { await ev(`document.getElementById(${JSON.stringify(id)}).click(); true`); await waitFor(`!!document.querySelector('#queue-spend-panel ${sel}')`, id, 6000); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/queue?spend=Daily%20budgets' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await waitFor(`document.querySelector('#queue-tab-body > h2')?.textContent === 'Daily budgets' && document.querySelectorAll('#queue-tab-body .queue-spend-meter').length === 3 && document.querySelectorAll('#queue-tab-body .queue-spend-held tbody tr').length === 4`, w + ': the daily budgets', 10000);
            const nexts = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-next')].map(x => x.textContent)`);
            assert.equal(nexts[1], 'now: new tasks start on the cheaper model', 'the mock\'s words for the Web app team');
            const rows = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-held tbody tr')].map(r => [...r.cells].filter(c => c.getClientRects().length && c.textContent).map(c => c.textContent))`);
            const byWho = Object.fromEntries(rows.map(r => [r[0].replace(/(Web app|Docs)$/, ''), r]));
            assert.deepEqual(byWho['Frontend Dev'].slice(1, 4), ['Its next task starts on the cheaper model', 'Cheaper model', 'Web app team · today'], w + ': a switched agent, as the mock');
            assert.deepEqual(byWho['Backend Dev'].slice(1, 4), ['Nothing yet: its running task finishes first', 'Cheaper model next', 'Web app team · today'], w + ': one whose running task finishes first');
            const pills = await ev(`[...document.querySelectorAll('#queue-tab-body .queue-spend-held .chip-tag')].map(p => [p.textContent, getComputedStyle(p).backgroundColor])`);
            const bg = Object.fromEntries(pills);
            assert.notEqual(bg['Cheaper model'], bg['Waiting'], 'the cheaper model is the mock\'s blue pill, not the amber Waiting');
            assert.equal(bg['Cheaper model'], bg['Cheaper model next']);
            if (w === 1280) assert.match(await text(`#queue-nav-list button[data-key="spend:Daily budgets"]`), /3 budgets.*2 waiting/, 'a slowed agent works on: only what waits is counted, as the mock');
            assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, w + ': no sideways page scroll');
            await ev(framesJs(2));
            await shot(`held-${w}`);
            if (mobile) { await ev(`document.querySelector('#queue-tab-body .queue-spend-held').scrollIntoView(); true`); await ev(framesJs(2)); await shot('table-390'); }

            await tab('queue-spend-tab-rules', '.queue-spend-rules');
            assert.match(await text('#queue-spend-panel'), /At 90%: new tasks start on the cheaper model: Claude agents on claude-haiku-5-5, Codex agents on gpt-5-mini\. A Claude agent is switched between its tasks; another kind at its next start; any other kind is not switched\. It goes back at the next period\./);
            await tab('queue-spend-tab-records', 'table');
            const recs = await ev(`[...document.querySelectorAll('#queue-spend-panel tbody tr td:first-child')].map(c => c.textContent)`);
            assert.deepEqual(recs, ['Frontend Dev (Web app) moved to gpt-5-mini from gpt-5', 'Frontend Dev (Web app) went back to gpt-5'], w + ': each switch, and each going back');
            await tab('queue-spend-tab-definition', '.queue-spend-def');
            const def = JSON.parse(await ev(`document.querySelector('#queue-spend-panel .queue-spend-def').textContent`));
            assert.deepEqual(def.stages[2].model, stages[2].model, 'the definition keeps the cheaper models');
            await tab('queue-spend-tab-held', '.queue-spend-held');
        }
        console.log('PASS queue_spend_slow: the cheaper-model meter words, Cheaper model and Cheaper model next rows as blue pills, the models in Rules, each switch in Records, the definition, 1280 and 390');
    } catch (e) { console.error(e); process.exitCode = 1; } finally { await client.close(); }
})();
