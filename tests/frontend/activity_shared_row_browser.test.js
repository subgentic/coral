// Activity on the shared Inbox row (goal #347, task #22405; spec v5 sections 8, 12 and 13, the approved mock v4 "Unified Row Grammar"). At 1280: under the day headings every row is flat
// (⚑ goal · task in its context line, its team at the right) and Team, Agent, Status and Time line up on every row; the time is the clock (the day is the heading's); "Your note:" is a box
// at most 900 px wide from the title's left edge; a hover puts the actions over Status and Time only, no row moving by a pixel. Grouped by Goal and task, a goal row folds its tasks and the
// actions under them (30 px a level), the goal's team once at its head, and a fold is one hidden (nothing is rebuilt). At 390: one strip under the lines, the time at its end, no sideways
// scroll. Light and dark. The record is stubbed (/api/activity), the rows are the real folder's; drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { assertContextNumbers } = require('./helpers/context_numbers');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const M = require('./helpers/inbox_row_measure');

const mid = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
const hex = c => c.repeat(64), min = n => new Date(Math.max(mid + (300 - n) * 1000, Date.now() - n * 60000)).toISOString(), // today, whatever the hour the suite runs at
    yday = n => new Date(mid - n * 60000).toISOString(); // yesterday evening
const G104 = { goal_team: 'Harbor Web', goal_state: 'active', goal_driver: 'Orchestrator', goal_tasks_done: 3, goal_tasks_total: 5 }; // the goal's facts as task #22436 sends them
const actions = [ // the mock's Activity rows: a file sent back with your note, an answered question, a permission allowed from the Hub, an approved file, yesterday a closed goal and a denied image
    { id: 6, goal_id: 104, goal_title: 'Checkout flow refresh', ...G104, task_id: 412, task_title: 'Cart summary responsive layout', team: 'harbor-web', at: min(10), action: 'changes', item_kind: 'file', item_id: hex('a'), version: hex('a'), title: 'checkout-mock-v2.html', asker: 'UI Designer', note: 'Tighten the spacing above the promo input at 390px and re-upload as v3.', file_n: 2, file_latest_n: 3, source: 'local',
        file_versions: [{ digest: hex('9'), n: 1 }, { digest: hex('a'), n: 2 }, { digest: hex('b'), n: 3 }] },
    { id: 5, goal_id: 104, goal_title: 'Checkout flow refresh', ...G104, task_id: 412, task_title: 'Cart summary responsive layout', team: 'harbor-web', at: min(45), action: 'answer', item_kind: 'question', item_id: '77', title: 'Show tax estimate inline before the address step?', asker: 'Orchestrator', note: 'Yes, show an estimate line with ZIP lookup', source: 'local' },
    { id: 4, team: 'meadow-ops', at: min(80), action: 'prompt_allow', item_kind: 'agent', item_id: 'release-pilot', title: 'Release Pilot', note: 'Yes, and switch to auto mode', source: 'hub' },
    { id: 3, goal_id: 104, goal_title: 'Checkout flow refresh', ...G104, team: 'harbor-web', at: min(130), action: 'approve', item_kind: 'file', item_id: hex('c'), version: hex('c'), title: 'webhook-retry-spec.md', asker: 'API Builder', note: '', file_n: 2, file_latest_n: 2, source: 'local' },
    { id: 2, team: 'harbor-web', at: yday(30), action: 'goal_close', item_kind: 'goal', item_id: '91', goal_id: 91, goal_title: 'Spring onboarding checklist', goal_team: 'harbor-web', goal_state: 'closed', goal_driver: 'Docs Writer', goal_tasks_done: 4, goal_tasks_total: 4, title: 'Spring onboarding checklist', note: '', source: 'local' },
    { id: 1, goal_id: 108, goal_title: 'Status pill refresh', team: 'lantern-app', at: yday(90), action: 'deny', item_kind: 'file', item_id: hex('d'), version: hex('d'), title: 'draft-banner-old.png', asker: 'UI Designer', note: 'Replaced by monochrome status pill', file_n: 1, file_latest_n: 1, source: 'local' },
];
const T = '#group-table-view';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const { Input } = client;
    const shot = require('./helpers/scene_shots')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) for (const theme of ['dark', 'light']) for (const mode of ['none', 'task']) {
            const at = `${w} ${theme} ${mode === 'none' ? 'days' : 'goal and task'}: `;
            await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-inbox-activity-group-mode', '${mode}'); } catch (e) {}` });
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => { window.T.state.settings = { ...window.T.state.settings, inbox_welcome: 'off' }; document.documentElement.setAttribute('data-theme', '${theme}'); const real = window.fetch;
                window.fetch = (u, o) => { const path = new URL(String(u), location.href).pathname; if (path === '/api/activity') return Promise.resolve(new Response(JSON.stringify({ actions: ${JSON.stringify(actions)}, check: { intact: true, rows: ${actions.length} } }), { status: 200, headers: { 'content-type': 'application/json' } })); return real(u, o); };
                window.switchNavTab('hub-inbox'); return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup('activity')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .al-row.ir-row').length >= ${mode === 'none' ? actions.length : actions.length + 3}`, `${at}the rows on the shared row`, 10000);
            await ev(framesJs(3));
            assert.equal(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), true, `${at}no sideways scroll`);
            const rows = await ev(M.readRowsJs(T));
            M.assertRowNames(rows);
            if (mode === 'none') {
                assert.ok(await ev(`[...document.querySelectorAll('${T} .al-date-head')].map(h => h.firstChild.textContent).join() === 'Today,Yesterday'`), `${at}the day headings stay the view's`);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .al-row .ir-time')].every(t => /^\\d{1,2}:\\d{2}( ?[AP]M)?$/i.test(t.textContent.trim()) && !!t.getAttribute('datetime'))`), `${at}every time is the clock, with its stamp`);
                assert.deepEqual(await ev(`[...document.querySelectorAll('${T} .al-row .ir-status')].map(s => s.textContent.trim())`), ['↺ Sent back', 'Answered', '✓ Allowed', '✓ Approved', '✓ Closed', '× Denied'], `${at}the verdict with its mark`);

            await assertContextNumbers(ev, `activity-shared ${w}`, { need: 1 });
                assert.ok(await ev(`(() => { const r = document.querySelector('${T} .al-row[data-key]'); const c = r.querySelector('.ir-refs'); return !!c.querySelector('a, button') && [...c.querySelectorAll('a, button')].some(a => /Cart summary/.test(a.getAttribute("aria-label")||"")) && !!r.querySelector('.ir-team'); })()`), `${at}a flat row: ⚑ goal · task in its context line, its team at the right`);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .al-row .ir-context')].some(c => /via Coral Hub/.test(c.textContent)) && [...document.querySelectorAll('${T} .al-row .ir-quote-line')].some(q => /Yes, show an estimate/.test(q.textContent) && /Orchestrator/.test((q.nextElementSibling || {}).textContent || '') && !q.closest('.ir-context'))`), `${at}the Hub segment and the answer to its asker`);
                assert.equal(await ev(`[...document.querySelectorAll('${T} .al-row .ir-prog')].map(p => p.textContent.trim()).join()`), '4/4 tasks done', `${at}a closed goal shows its tasks done (task #22436), the mock's only progress in the days view`);
                assert.equal(await ev(`[...document.querySelectorAll('${T} .al-row .ir-body')].map(b => b.textContent.trim()).join('|')`), 'Your note: Tighten the spacing above the promo input at 390px and re-upload as v3.', `${at}a send-back's note is the one box`);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .al-row .ir-quote-line .ir-quote')].some(q => /Replaced by monochrome/.test(q.textContent))`), `${at}a denial's note is a quote on its own line`);
            } else {
                assert.ok(await ev(`(() => { const g = document.querySelector('${T} .al-row.ir-goal'); return !!g && !g.querySelector('.ir-prog') && /\\d+ actions?/.test(g.querySelector('.ir-context').textContent) && !!g.querySelector('.ir-fold'); })()`), `${at}a goal head: its actions counted, a fold, no progress`);
                const gh = await ev(`(() => { const g = [...document.querySelectorAll('${T} .al-row.ir-goal')].find(h => /Checkout flow/.test(h.textContent)); return { status: g.querySelector('.ir-status')?.textContent.trim(), agent: g.querySelector('.ir-agent')?.getAttribute('aria-label'), team: !!g.querySelector('.ir-team') }; })()`);
                assert.deepEqual(gh, { status: 'Active', agent: 'Open Orchestrator', team: true }, `${at}the goal head shows its state, its driver and its team (task #22436)`);
                assert.ok(await ev(`(() => { const t = document.querySelector('${T} .al-row.ir-task'); return !!t && t.dataset.depth === '1' && !t.querySelector('.ir-team'); })()`), `${at}a task under its goal, the goal's team inherited`);
                assert.ok(await ev(`[...document.querySelectorAll('${T} .al-row.ir-item')].some(r => r.dataset.depth === '2')`), `${at}an action under its task`);
                if (!mobile) {
                    const fold = await ev(`(() => { const g = document.querySelector('${T} .al-row.ir-goal'), body = document.getElementById(g.querySelector('.ir-fold').getAttribute('aria-controls')); window.__kid = body.querySelector('.ir-row'); g.querySelector('.ir-fold').click(); const shut = body.hidden; g.querySelector('.ir-fold').click(); return { shut, open: !body.hidden, same: body.querySelector('.ir-row') === window.__kid }; })()`);
                    assert.deepEqual(fold, { shut: true, open: true, same: true }, `${at}the fold hides and shows the goal's rows without rebuilding them`);
                }
            }
            if (!mobile) {
                M.assertLinedUp(rows, at);
                M.assertBodyCap(rows, at);
                M.assertSameHeight(rows, at); // task #22901: the third line is always there
                await M.assertHover({ ev, Input, framesJs, scope: T, sel: '.al-row.ir-item[data-kind="file"]', rest: rows, at });
                await M.assertFocusSwap({ ev, Input, framesJs, scope: T, sel: '.al-row.ir-item[data-kind="file"]', rest: rows, at });
            } else M.assertPhoneStrip(rows, at);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: 1 }); await ev(`document.activeElement?.blur(); new Promise(r => setTimeout(() => r(true), 400))`); // the hover swap's fade is over before the shot
            await shot(`activity-shared-row-${mode}-${w}-${theme}`);
        }
        console.log('ok activity_shared_row');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
