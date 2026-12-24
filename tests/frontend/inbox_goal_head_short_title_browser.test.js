// Task #23491 (Fable's follow-up on task #23413, review task #23445): grouped by Goal with Show tasks On, Needs you drew the goal's head and its task's row with the team's whole first request
// (five lines each at 390) before the question. Both rows show the goal's short title, the one the Goal filter chip uses (goal_short.js), with the whole title as their tooltip. Only Needs you does this: the Goals
// ledger and Activity keep the whole title (goals_phone_title pins it); the row library is checked directly for both. 1280 and 390, dark. The questions route is stubbed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { seedNeedsDefaults } = require('./helpers/needs_defaults'); // task #28914: a fresh Needs you is ungrouped; this suite draws the grouped list

const GOAL = 'We are starting a small open-source tool called Tidepool. It reads tide tables from a CSV file, draws the next week as a chart and warns when a low tide falls in daylight, so people can plan rock-pool walks.';
const SHORT = 'We are starting a small open-source tool called Tidepool';
const ASK = 'What private contact should the code of conduct give for reporting incidents?';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = `(window.__coralStatic || '/static/')`;
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await ev(`localStorage.clear(); sessionStorage.clear(); true`); // a fresh Needs you: grouped by Goal, Show tasks On
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await ev(`(() => { window.__asks = [{ board: 'tide-team', board_label: 'tide-team', kind: 'ask', id: 51, asker: 'Orchestrator', goal_id: 1, goal_title: ${JSON.stringify(GOAL)}, task_id: 1, task_title: ${JSON.stringify(GOAL)}, text: ${JSON.stringify('@Operator ' + ASK)}, at: new Date(Date.now() - 60000).toISOString() }];
                const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`); await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!document.querySelector('#group-table-view .nl-goal .ir-name') && !!document.querySelector('#group-table-view .nl-task .ir-name') && document.getElementById('group-table-view').textContent.includes(${JSON.stringify(ASK)})`, at + 'the goal head, its task row and the question', 10000);
            await settle(300);
            const r = await ev(`(() => { const v = document.getElementById('group-table-view'), one = sel => { const n = v.querySelector(sel + ' .ir-name'), row = n && n.closest('.nl-row, .ir-row') || n; return n ? { text: (n.querySelector('.ir-mode-title') || n).textContent.replace(/\\s+/g, ' ').trim(), tip: n.title, id: row.querySelector('.ir-id')?.textContent.trim(), h: Math.round((row || n).getBoundingClientRect().height) } : null; };
                return { goal: one('.nl-goal'), task: one('.nl-task') }; })()`);
            console.log(at + JSON.stringify(r));
            for (const [k, what] of [['goal', 'goal head'], ['task', 'task row']]) {
                const x = r[k];
                if (k === 'task') check(x?.id === 'task #1', at + 'the task keeps its separate task number');
                check(k === 'goal' ? x && x.text === SHORT : x && x.text === SHORT, `${at}the ${what} shows the short title, as the Goal filter chip does, with no #N on the goal (#23846): ${JSON.stringify(x && x.text)}`);
                check(x && x.tip === GOAL, `${at}the ${what}'s tooltip is the whole title: ${JSON.stringify(x && x.tip)}`);
                if (mobile) check(x && x.h <= 140, `${at}the ${what} is not five lines of the first request (${x && x.h} px high)`);
            }
            const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/goal-head-short-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        }
        // the shared row library: only a model that asks for it (Needs you's goal head and task row) shows the short form, and only past 60 characters; the Goals ledger and Activity keep the whole title (goals_phone_title)
        const lib = await ev(`(async () => { const { rowOf } = await import(${S} + 'inbox_row.js'); const name = m => { const n = rowOf(m).row.querySelector('.ir-name'); return { text: (n.querySelector('.ir-mode-title') || n).textContent.replace(/^#\\d+\\s*/, ''), tip: n.title }; };
            return { goal: name({ kind: 'goal', key: 'g', id: 1, title: ${JSON.stringify(GOAL)}, shortTitle: true }), plainGoal: name({ kind: 'goal', key: 'pg', id: 41, title: 'Checkout redesign: one page, guest checkout first', shortTitle: true }), ledger: name({ kind: 'goal', key: 'l', id: 1, title: ${JSON.stringify(GOAL)} }), task: name({ kind: 'task', key: 't', id: 1, title: ${JSON.stringify(GOAL)} }) }; })()`);
        check(lib.goal.text === SHORT && lib.goal.tip === GOAL, `row library: Needs you's goal head is its short title, the whole title its tooltip: ${JSON.stringify(lib.goal)}`);
        check(lib.plainGoal.text === 'Checkout redesign: one page, guest checkout first' && lib.plainGoal.tip === '', `row library: a goal title of one line is kept whole: ${JSON.stringify(lib.plainGoal)}`);
        check(lib.ledger.text === GOAL && lib.task.text === GOAL, `row library: a goal or task row of another view (Goals, Activity) keeps its whole title: ${JSON.stringify([lib.ledger.text.length, lib.task.text.length])}`);
        assert.deepEqual(problems, [], 'Goal head and task row titles:\n  ' + problems.join('\n  '));
        console.log('PASS the goal head and its task row show the short goal title, the whole title as their tooltip, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
