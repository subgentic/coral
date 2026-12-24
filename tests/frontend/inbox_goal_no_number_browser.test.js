// Task #23888 (the Operator, 2026-12-03 on v2.1.25, Needs you goal rows '#309 Find whe...', '#334 First soci...': "the numbers should go away completely here, for the goal"): no goal #N on any goal row or
// goal head of the Inbox lists. Needs you (goal heads and the questions under them) and Activity (by Day, where a goal's own action is a row, and by Goal, where each goal is a head) show the goals by
// their titles; no '#309' or '#334' is drawn, at 1280 and 390. Task numbers are not in scope, and the Goals list keeps its grey numbers (task #23923). The asks are the stubbed /api/operator-asks
// route (as in needs_loose_by_time_browser) and the actions the stubbed /api/activity route (as in activity_threads_browser). CORAL_SCREENSHOT_DIR=<dir> saves a shot of each view and width.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { seedNeedsDefaults } = require('./helpers/needs_defaults'); // task #28914: a fresh Needs you is ungrouped; this suite draws the grouped list

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const shoot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // what a person reads: the visible text of the list, without what is hidden (a closed fold, an off-screen menu)
    const seen = sel => ev(`(document.querySelector(${JSON.stringify(sel)})?.innerText || '').replace(/\\s+/g, ' ')`);
    const numbers = text => (text.match(/#(?:309|334)(?!\d)/g) || []);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `['coral.inbox.tab', 'coral-inbox-group-mode', 'coral-inbox-group-review-goal', 'coral-inbox-needs-filters', 'coral-inbox-activity-group-mode', 'coral-inbox-activity-filters', 'coral-inbox-task-open'].forEach(k => localStorage.removeItem(k));` });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const now = Date.now(), ago = n => new Date(now - n * 60000).toISOString(), G1 = 'Find where agents get stuck', G2 = 'First social post';
                window.__asks = [
                    { id: 81, kind: 'ask', board: 'Shop site', asker: 'Frontend Dev', text: '@Operator Keep the stuck list on the Home page?', at: ago(5), goal_id: 309, goal_title: G1 },
                    { id: 82, kind: 'ask', board: 'Shop site', asker: 'Writer', text: '@Operator Post it on Monday?', at: ago(9), goal_id: 334, goal_title: G2, task_id: 4410, task_title: 'Draft the post' }];
                const base = { team: 'Shop site', actor: 'operator', source: 'local', at: ago(3) };
                window.__activityRows = [
                    { ...base, id: 901, action: 'answer', item_kind: 'question', item_id: '81', title: 'Keep the stuck list?', note: 'Yes', asker: 'Frontend Dev', goal_id: 309, goal_title: G1, at: ago(2) },
                    { ...base, id: 902, action: 'goal_close', item_kind: 'goal', item_id: '334', title: G2, note: 'Posted', goal_id: 334, goal_title: G2, at: ago(4) }];
                const orig = window.fetch.bind(window), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const p = new URL(String(u), location.href).pathname;
                    if (p === '/api/operator-asks') return json(window.__asks);
                    if (p === '/api/activity') return json({ actions: window.__activityRows, check: { intact: true, rows: window.__activityRows.length } });
                    if (/^\\/api\\/goals$/.test(p)) return json({ goals: [{ id: 309, board_id: 'Shop site', title: G1, state: 'active', updated_at: ago(5) }, { id: 334, board_id: 'Shop site', title: G2, state: 'active', updated_at: ago(9) }] });
                    return orig(u, o); };
                return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);

            // 1. Needs you: each goal is a head with its title; neither the heads nor the rows under them draw the goal's number
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .needs-ledger .nl-group-head.nl-goal').length >= 2 && /Post it on Monday/.test(document.querySelector('#group-table-view .needs-ledger')?.innerText || '')`, at + 'two goal heads, their questions shown', 15000);
            const needs = await seen('#group-table-view .needs-ledger');
            if (!/Find where agents get stuck/.test(needs) || !/First social post/.test(needs)) problems.push(at + 'Needs you names each goal by its title: ' + needs.slice(0, 300));
            if (numbers(needs).length) problems.push(at + 'Needs you draws no goal number: ' + JSON.stringify(numbers(needs)) + ' in ' + needs.slice(0, 400));
            await shoot(`goal-no-number-needs-${w}`);

            // 2. Activity by Day: a goal's own action (its close) is a row named by the goal's title, with no number
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup('activity')).then(() => true)`);
            await waitFor(`document.querySelectorAll('.activity-folder .al-row').length >= 2`, at + 'the Activity rows', 15000);
            await ev(framesJs(3));
            const day = await seen('.activity-folder');
            if (!/First social post/.test(day)) problems.push(at + 'Activity by Day names the closed goal by its title: ' + day.slice(0, 300));
            if (numbers(day).length) problems.push(at + 'Activity by Day draws no goal number: ' + JSON.stringify(numbers(day)) + ' in ' + day.slice(0, 400));

            // 3. Activity by Goal: each goal is a head with its title and no number
            await ev(`(async () => { const t0 = Date.now(); while (!document.querySelector('.al-visible-group [role=menu]:not([hidden])')) { document.querySelector('.al-visible-group > button')?.click(); if (Date.now() - t0 > 10000) throw new Error('the Group by menu did not open'); await new Promise(r => setTimeout(r, 50)); } [...document.querySelectorAll('.al-visible-group [role=menuitemcheckbox]')].find(b => b.textContent.trim() === 'Goal').click(); return true; })()`);
            await waitFor(`document.querySelectorAll('.activity-folder .al-group-head').length >= 2`, at + 'Activity grouped by goal', 10000);
            await ev(framesJs(3));
            const byGoal = await seen('.activity-folder');
            const heads = await ev(`[...document.querySelectorAll('.activity-folder .al-group-head')].map(h => h.querySelector('.ir-title')?.innerText.replace(/\\s+/g, ' ').trim())`);
            if (!heads.some(t => /Find where agents get stuck/.test(t)) || !heads.some(t => /First social post/.test(t))) problems.push(at + 'Activity by Goal heads each goal by its title: ' + JSON.stringify(heads));
            if (numbers(byGoal).length) problems.push(at + 'Activity by Goal draws no goal number: ' + JSON.stringify(heads));
            await shoot(`goal-no-number-activity-${w}`);
            if (await ev(`document.documentElement.scrollWidth > innerWidth + 1`)) problems.push(at + 'no sideways scroll');
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'goal numbers in the Inbox lists:\n  ' + problems.join('\n  '));
    console.log('PASS no goal number on the Inbox goal rows and heads (Needs you, Activity by Day and by Goal), each goal named by its title, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
