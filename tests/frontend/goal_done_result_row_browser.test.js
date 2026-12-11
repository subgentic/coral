// Task #25094 (Beta Tester Phone walk of v2.1.31, M4 and M2).
// M4: after the last approval, Needs you said only "You're all caught up". It gave no word that the work was finished and no way to open it.
//   Now a goal the person started, once the team closes it, is one row. The row says what was made ("Result: index.html"), and Open result opens that file on the goal's page.
//   Reopen goal is in the row's menu.
// M2: right after Launch team, the "first task saved as the goal" toast sat on the Needs you tabs (Waiting on you, Waiting on an agent) on a team page at 390.
//   Now a toast starts below them.
// Real server: the goal's task is completed with its result file, and a stand-in Orchestrator closes the goal. Shots go to CORAL_SCREENSHOT_DIR when it is set.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shots = process.env.CORAL_SCREENSHOT_DIR || '';
    const api = (method, p, body, headers) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : JSON.stringify(typeof body === 'string' ? body : JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    const shoot = async name => { if (!shots) return; const { data } = await Page.captureScreenshot({ format: 'png' }); fs.writeFileSync(path.join(shots, name), Buffer.from(data, 'base64')); };
    const setTheme = t => ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(t)}); true`);
    const boards = [];
    try {
        { const r = await fetch(BASE + '/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inbox_goal_closed: 'true' }) }); assert.ok(r.ok, 'Goals an agent closed is switched on for this test: ' + r.status); } // off by default (task #25682); these rows are what the test is about
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await load('/');
        for (const width of (process.env.CORAL_TEST_WIDTHS || '1280,390').split(',').map(Number)) { // one width at a time for a before shot of each
            const B = `gdr-${width}-${Date.now().toString(36)}`; boards.push(B);
            const title = `Make a one-page todo app ${width}`;
            assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator' })).status < 300);
            const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title, outcome: 'A todo page', done_when: 'It runs' });
            assert.equal(g.status, 201, JSON.stringify(g)); const goal = g.body.id;
            assert.equal((await api('PATCH', `/api/board/${B}/goals/${goal}`, { subscriber_id: 'Operator', state: 'active' })).status, 200);
            const t = await api('POST', `/api/board/${B}/tasks`, { title: 'Build the page', body: 'x', created_by: 'orch', priority: 'medium', goal_id: goal, assigned_to: 'orch' });
            assert.ok(t.status < 300, JSON.stringify(t)); const task = t.body.id;
            assert.ok((await api('POST', `/api/board/${B}/tasks/claim`, { subscriber_id: 'orch', task_id: task })).status < 300);
            const done = await api('POST', `/api/board/${B}/tasks/${task}/complete`, { subscriber_id: 'orch', message: 'done', outcome: 'success', artifacts: [{ name: 'index.html', content: '<!doctype html><title>Todo</title><h1>Todo</h1>' }] }); // the task's result file
            assert.ok(done.status < 300, JSON.stringify(done));
            const closed = await api('POST', `/api/board/${B}/goals/${goal}/close`, { subscriber_id: 'orch', state: 'done', reason: 'The page is built and approved' });
            assert.equal(closed.status, 200, JSON.stringify(closed));

            await Emulation.setDeviceMetricsOverride({ width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: width === 390 });
            await load('/');
            if (width === 390) { // M2: on a team page's Needs tab a toast starts below the Waiting on you / Waiting on an agent tabs
                await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'needs' }); true`);
                await waitFor(`[...document.querySelectorAll('.inbox-needs-tabs')].some(e => e.getClientRects().length)`, 'the team page shows the Needs you tabs', 15000);
                await ev(`import(${S} + 'notifications.js').then(m => { m.showToast("Your first task is saved as the team's goal: it is on the Goals tab.", false, 20000); return true; })`);
                await waitFor(`!!document.querySelector('#toast-host .toast')`, 'the toast is shown', 5000);
                await waitFor(`(() => { const t = document.querySelector('#toast-host .toast'); return !!t && t.getClientRects().length > 0 && [t, t.parentElement].flatMap(e => e.getAnimations()).every(a => a.playState !== 'running'); })()`, 'the toast has slid in and stopped', 5000); // the column is placed on the next frame, and slides in over 0.3 s (task #25189: a wait, not a sleep)
                const at = await ev(`(() => { const t = document.querySelector('#toast-host .toast').getBoundingClientRect(), tabs = [...document.querySelectorAll('.inbox-needs-tabs')].find(e => e.getClientRects().length).getBoundingClientRect(); return { toastTop: Math.round(t.top), toastBottom: Math.round(t.bottom), tabsTop: Math.round(tabs.top), tabsBottom: Math.round(tabs.bottom) }; })()`);
                for (const theme of ['dark', 'light']) { await setTheme(theme); await shoot(`toast-390-${theme}.png`); }
                await setTheme('dark');
                assert.ok(at.toastTop >= at.tabsBottom || at.toastBottom <= at.tabsTop, `the toast does not cover the Needs you tabs: ${JSON.stringify(at)}`);
                await ev(`document.querySelectorAll('#toast-host .toast .toast-close').forEach(b => b.click()); true`);
            }
            await ev(`localStorage.setItem('coral-inbox-group-mode','none'); window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
            const rowOf = `[...document.querySelectorAll('#group-table-view .nl-row, #group-table-view tr')].find(r => r.textContent.includes(${JSON.stringify(title)}))`;
            await waitFor(`!!(${rowOf})`, `${width}: the finished goal has its row`, 20000);
            await waitFor(`/Result: index\\.html/.test((${rowOf}).textContent)`, `${width}: the finished goal's row says what was made`, 15000); // the result is read after the row is drawn: the shots wait for it (task #25189: a wait, not a sleep)
            for (const theme of ['dark', 'light']) { await setTheme(theme); await shoot(`done-row-${width}-${theme}.png`); }
            await setTheme('dark');
            const row = await ev(`(() => { const r = ${rowOf}, b = [...r.querySelectorAll('button')].find(x => x.textContent.trim() === 'Open result'); return { text: r.textContent, button: !!b, visible: !!b && getComputedStyle(b.closest('.nl-actions') || b).visibility === 'visible' && b.getClientRects().length > 0, empty: !!document.querySelector('#group-table-view')?.textContent.includes("You're all caught up") }; })()`);
            assert.ok(row.button && row.visible, `${width}: Open result is the row's button and shows at rest: ${JSON.stringify(row)}`);
            assert.ok(row.text.includes('Goal closed as done by orch'), `${width}: the row says the team finished it: ${row.text}`);
            assert.ok(!row.empty, `${width}: Needs you does not say "all caught up" beside the row`);
            // Reopen goal is in the row's menu, after Open result
            const menu = await ev(`(() => { const r = ${rowOf}, m = r.querySelector('.inbox-row-more-toggle'), list = m && document.getElementById(m.getAttribute('aria-controls')); return list ? [...list.querySelectorAll('[role=menuitem]')].map(e => e.textContent.trim()) : null; })()`);
            assert.ok(menu && menu.includes('Reopen goal') && menu.includes('Dismiss'), `${width}: the menu has Reopen goal and Dismiss: ${JSON.stringify(menu)}`);
            // Open result: the goal's page, its Artifacts tab, the file open
            await ev(`[...(${rowOf}).querySelectorAll('button')].find(x => x.textContent.trim() === 'Open result').click(); true`);
            await waitFor(`location.pathname.includes('/inbox/goals/') && document.querySelector('#goal-tab-artifacts')?.getAttribute('aria-selected') === 'true'`, `${width}: Open result opens the goal on its Artifacts tab`, 15000);
            await waitFor(`[...document.querySelectorAll('.goal-detail-pane:not([hidden]), .detail-pane:not([hidden])')].some(p => p.textContent.includes('index.html'))`, `${width}: the file is open in the goal's pane`, 15000);
            await shoot(`done-open-${width}-dark.png`);

        }
        console.log('PASS a finished goal the person started is one Needs you row that says what was made and opens it; a toast starts below the Needs you tabs');
    } finally {
        await removeBoards(ev, boards).catch(() => {}); await client.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
