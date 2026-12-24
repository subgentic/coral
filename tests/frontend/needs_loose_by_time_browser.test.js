// Task #23894 (the Operator, 2026-12-03 on v2.1.25: "tasks not assigned to goals are getting grouped below, but it is also pushing new tasks down to the bottom where it's easy to miss"):
// on Needs you, grouped by goal, an item with no goal is a row of its own among the goal heads, not a "Not tied to a goal" group after them. Goals and loose items read newest first, a goal
// by its newest item: a question asked a minute ago sits above goals whose items are hours old, and a days-old loose question sits below them. At 1280 and 390, on the stubbed
// /api/operator-asks route (as in needs_ledger_browser). CORAL_SCREENSHOT_DIR=<dir> saves a shot of each width.
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { ['coral.inbox.tab', 'coral-inbox-group-review-goal', 'coral-inbox-needs-filters'].forEach(k => localStorage.removeItem(k)); localStorage.setItem('coral-inbox-group-mode', 'goal');
                const now = Date.now(), ago = n => new Date(now - n * 60000).toISOString(), G41 = 'Checkout redesign', G38 = 'Spring sale emails';
                window.__asks = [
                    { id: 71, kind: 'ask', board: 'Shop site', asker: 'Frontend Dev', text: '@Operator Keep the phone number field?', at: ago(300), goal_id: 41, goal_title: G41 },
                    { id: 72, kind: 'ask', board: 'Shop site', asker: 'Designer', text: '@Operator Two columns or one?', at: ago(420), goal_id: 41, goal_title: G41 },
                    { id: 73, kind: 'ask', board: 'Shop site', asker: 'Writer', text: '@Operator Send the second email on Friday?', at: ago(900), goal_id: 38, goal_title: G38 },
                    { id: 74, kind: 'ask', board: 'Shop site', asker: 'Orchestrator', text: '@Operator New question: restart the Reviewer?', at: ago(1) },
                    { id: 75, kind: 'ask', board: 'Shop site', asker: 'QA', text: '@Operator Old question: keep the old test box?', at: ago(4000) }];
                const orig = window.fetch.bind(window), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const p = String(u); if (p === '/api/operator-asks') return json(window.__asks);
                    if (/\\/api\\/goals(?:\\?|$)/.test(p)) return json({ goals: [{ id: 41, board_id: 'Shop site', title: G41, state: 'active', updated_at: ago(300) }, { id: 38, board_id: 'Shop site', title: G38, state: 'active', updated_at: ago(900) }] });
                    return orig(u, o); };
                return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .needs-ledger .nl-group-head.nl-goal').length >= 2 && /New question/.test(document.querySelector('#group-table-view .needs-ledger')?.textContent || '')`, at + 'two goal heads and the new question', 15000);
            const top = await ev(`(() => { const list = document.querySelector('#group-table-view .needs-ledger .nl-list');
                return [...new Set([...list.querySelectorAll('.nl-group-head, .nl-row')].filter(n => !n.closest('.nl-group-body') && n.getClientRects().length))].map(n => n.classList.contains('nl-group-head') ? 'goal ' + (n.querySelector('.nl-title')?.textContent || '').trim() : 'row ' + ((/New question|Old question/.exec(n.textContent) || ['?'])[0])); })()`);
            const want = ['row New question', 'goal Checkout redesign', 'goal Spring sale emails', 'row Old question'];
            if (JSON.stringify(top) !== JSON.stringify(want)) problems.push(at + 'the list reads newest first, loose questions among the goals: ' + JSON.stringify(top));
            if (/not tied to a goal/i.test(await ev(`document.querySelector('#group-table-view .needs-ledger').textContent`))) problems.push(at + 'no "Not tied to a goal" group');
            const loose = await ev(`[...document.querySelectorAll('#group-table-view .needs-ledger .nl-question')].filter(r => /New question|Old question/.test(r.textContent)).map(r => ({ depth: r.dataset.depth || '', inGroup: !!r.closest('.nl-group-body'), shown: r.getClientRects().length > 0 }))`);
            if (loose.length !== 2 || loose.some(r => r.inGroup || !r.shown || !['', '0'].includes(r.depth))) problems.push(at + 'each loose question is a shown top-level row: ' + JSON.stringify(loose));
            if (await ev(`document.documentElement.scrollWidth > innerWidth`)) problems.push(at + 'no sideways scroll');
            if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/needs-loose-by-time-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'loose items on Needs you:\n  ' + problems.join('\n  '));
    console.log('PASS a new question with no goal reads above older goals, an old one below them, no "Not tied to a goal" group, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
