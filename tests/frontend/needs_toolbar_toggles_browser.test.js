// Native toolbar toggles (#23586), fixture from Group by (#14729, then v19 and the row library, task #22474): Needs you's toolbar menu has Goal (the default: one goal head per goal folding its rows, one list with no Questions / To review subheads,
// and with Show tasks On a task's row over its items) and None (flat rows); the choice is kept in this browser (it survives a reload) and the old keys map to it. A phone draws no menu but says
// "Group: Goal" and "Tasks: On" as chips above the list. 1280 and 390 px. Derived from inbox_task_threads_browser (its goal/task fixture).
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'task-threads-' + Date.now().toString(36);
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await seedNeedsDefaults(Page); await Page.addScriptToEvaluateOnNewDocument({ source: "if (!sessionStorage.getItem('keep-group-keys')) { localStorage.removeItem('coral-inbox-group-review-goal');localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-task-open'); }" }); // a page load starts clean, except the two loads below that keep what they were given
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            const snap = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/task-threads-${name}-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Dev', job_title: 'Developer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch.bind(window), json = b => Promise.resolve(Response.json(b)), hex = n => n.toString(16).padStart(64, '0');
                const file = (n, name, goal, task) => ({ id: hex(n), name, uri: 'coral://artifacts/' + hex(n), produced_by: 'Developer', session_id: 'p' + n, created_at: new Date(Date.now() - n * 60000).toISOString(), media_type: 'text/markdown', available: true, tags: ['for review'], goal_id: goal || null, goal_title: goal ? 'Threaded Needs you' : '', task_id: task || null, task_title: task === 11 ? 'Build the story' : task === 12 ? 'Write the docs' : '', series_id: 's' + n, version: 1 });
                window.__rows = [file(1, 'Story one.md', 1, 11), file(2, 'Story two.md', 1, 11), file(3, 'Docs draft.md', 1, 12), file(4, 'Goal level.md', 1, 0), file(5, 'Loose file.md', 0, 0)];
                window.__asks = [{ board: '${team}', kind: 'ask', id: 71, asker: 'Developer', text: 'Which docs format do you want?', cut: false, at: new Date(Date.now() - 30000).toISOString(), buttons: [], goal_id: 1, goal_title: 'Threaded Needs you', task_id: 12, task_title: 'Write the docs' },
                    { board: '${team}', kind: 'ask', id: 72, asker: 'Developer', text: 'Unrelated question with no goal', cut: false, at: new Date(Date.now() - 20000).toISOString(), buttons: [] }];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname === '/api/team-artifacts') return json(window.__reviewFixturePage(u, location.href, { '${team}': window.__rows })); if (u.pathname === '/api/operator-asks') return json(window.__asks); return original(url, opts); }; return true; })()`);
            // an agent waiting on a prompt, working on Task #11 (a live row: its goal and task come with it)
            await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(({ state }) => { window.__m.add('Waiting dev', 'W', 1, { sleeping: false, board_project: '${team}', session_id: 'waiting-dev' }); window.__m.add('Input dev', 'I', 1, { sleeping: false, board_project: '${team}', session_id: 'input-dev' }); window.__m.add('Stray dev', 'S', 1, { sleeping: false, board_project: '${team}', session_id: 'stray-dev' });
                const waiting = { waiting_for_input: true, waiting_since: new Date().toISOString() };
                state.liveSessions = state.liveSessions.map(s => s.session_id === 'waiting-dev' ? { ...s, ...waiting, waiting_kind: 'permission', waiting_summary: 'Allow npm test in the repo?', goal: { id: 1, title: 'Threaded Needs you', board: '${team}' }, task: { id: 11, title: 'Build the story' } }
                    : s.session_id === 'input-dev' ? { ...s, ...waiting, waiting_kind: 'other', waiting_summary: 'Which branch name should I use?', goal: { id: 1, title: 'Threaded Needs you', board: '${team}' }, task: { id: 12, title: 'Write the docs' } }
                    : s.session_id === 'stray-dev' ? { ...s, ...waiting, waiting_kind: 'permission', waiting_summary: 'Allow a stray command?' } : s); return true; })`);
            await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 10`, `${at}the ten items`, 20000);
            const group = '#needs-group-by', tasks = '#needs-show-tasks';
            if (mobile) { await ev(`document.querySelector('.nl-phone-count')?.click(); true`); }
            await waitFor(`document.querySelector('${group}')?.getClientRects().length > 0`, 'the toolbar is visible');
            await snap('on');
            const info = sel => ev(`(() => { const b = document.querySelector('${sel}'), r = b.getBoundingClientRect(); return { text: b.textContent, name: b.getAttribute('aria-label') || b.textContent, pressed: b.getAttribute('aria-pressed'), menu: b.hasAttribute('aria-haspopup'), icon: !!b.querySelector('.material-icons'), w: r.width, h: r.height }; })()`);
            for (const [sel, label, phone] of [[group, 'Group by goal', 'Group: Goal'], [tasks, 'Show tasks', 'Tasks: On']]) { // a phone's toggle says its chip's words, "Group: Goal" (task #25098, the v2.1.31 phone walk L5); its name is the toggle's own
                const b = await info(sel); check(b.text === (mobile ? phone : label) && b.name === label && b.pressed === 'true' && !b.menu && !b.icon, at + 'native on toggle: ' + JSON.stringify(b));
                check(!mobile || b.w >= 44 && b.h >= 44, at + '44px touch target: ' + JSON.stringify(b));
            }
            const native = await ev(`document.querySelector('${group}').hasAttribute('aria-pressed')`);
            await ev(`document.querySelector('${tasks}').click(); true`);
            check(await ev(`!document.querySelector('.nl-visible-group [role=menu]:not([hidden])')`), at + 'Show tasks opens no menu');
            if (native) {
                await waitFor(`!document.querySelector('.needs-ledger .nl-task')`, 'tasks hidden');
                await snap('tasks-off');
                check(await ev(`localStorage.getItem('coral-inbox-needs-show-tasks')`) === 'off', at + 'existing tasks key');
                await ev(`document.querySelector('${tasks}').focus(); true`);
                await client.Input.dispatchKeyEvent({ type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
                await client.Input.dispatchKeyEvent({ type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
                await waitFor(`document.querySelector('${tasks}')?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('.needs-ledger .nl-task')`, 'Space restores tasks');
            }
            await ev(`document.querySelector('${group}').click(); true`);
            check(await ev(`!document.querySelector('.nl-visible-group [role=menu]:not([hidden])')`), at + 'Group opens no menu');
            if (native) {
                await waitFor(`!document.querySelector('.needs-ledger .nl-goal')`, 'flat rows');
                check(await ev(`document.querySelector('${group}').getAttribute('aria-pressed') === 'false' && localStorage.getItem('coral-inbox-group-mode') === 'none'`), at + 'group off uses the existing key');
                await snap('off');
                await ev(`document.querySelector('${group}').focus(); true`);
                await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
                await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
                await waitFor(`document.querySelector('${group}')?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('.needs-ledger .nl-goal')`, 'Enter restores grouping');
            }
        }
        // Team Tasks uses the same two-state toolbar pattern; its phone toolbar remains compact.
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { const real = window.fetch.bind(window); window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href); if (p.pathname.endsWith('/${team}/tasks') && (!o.method || o.method === 'GET')) return Promise.resolve(Response.json({ tasks: [{ id: 11, title: 'Build the story', status: 'pending', goal_id: 1, goal_title: 'Threaded Needs you', created_at: new Date().toISOString() }], next_cursor: '' })); return real(u, o); }; window.openTeamPage('${team}', { tab: 'tasks' }); return true; })()`);
        await waitFor(`!!document.querySelector('#team-panel-tasks .team-tb-group')`, 'Team Tasks grouping control');
        check(await ev(`document.querySelector('#team-panel-tasks .team-tb-group').textContent === 'Group by goal'`), 'Team Tasks uses the same label');
        await ev(`document.querySelector('#team-panel-tasks .team-tb-group').click(); true`);
        await waitFor(`document.querySelector('#team-panel-tasks .team-tb-group')?.getAttribute('aria-pressed') === 'true'`, 'Team Tasks group on');
        check(await ev(`localStorage.getItem('coral-tasks-group') === 'goal' && !!document.querySelector('#team-panel-tasks .tasks-goal')`), 'Team Tasks keeps its key and draws goal heads');
        await ev(`document.querySelector('#team-panel-tasks .team-tb-group').click(); true`);
        await waitFor(`document.querySelector('#team-panel-tasks .team-tb-group')?.getAttribute('aria-pressed') === 'false'`, 'Team Tasks group off');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    assert.deepEqual(failures, []);
    console.log('PASS native toolbar toggles: grouping, task rows, stored keys, no menus, Space/Enter, 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
