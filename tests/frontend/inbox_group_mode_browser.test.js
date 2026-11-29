// Group by (#14729, then v19 and the row library, task #22474): Needs you's toolbar menu has Goal (the default: one goal head per goal folding its rows, one list with no Questions / To review subheads,
// and with Show tasks On a task's row over its items) and None (flat rows); the choice is kept in this browser (it survives a reload) and the old keys map to it. A phone draws no menu but says
// "Group: Goal" and "Tasks: On" as chips above the list. 1280 and 390 px. Derived from inbox_task_threads_browser (its goal/task fixture).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'task-threads-' + Date.now().toString(36);
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: "if (!sessionStorage.getItem('keep-group-keys')) { localStorage.removeItem('coral-inbox-group-review-goal');localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-task-open'); }" }); // a page load starts clean, except the two loads below that keep what they were given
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
            // v19: Needs you's Group by is a visible two-choice menu in the toolbar line, "Group by: Goal" or "None" (the Filters field and "Goal and task" are not drawn there; task headings are gone, ruling #287703)
            const menuBtn = `document.querySelector('#group-table-view .nl-visible-group button')`;
            const word = () => ev(`(${menuBtn} || {}).textContent`);
            const pick = async label => { await ev(`${menuBtn}.click(); true`); await waitFor(`!![...document.querySelectorAll('.nl-visible-group .menu-item, .nl-visible-group [role=menuitem]')].find(i => i.textContent.trim() === '${label}')`, `${at}the ${label} choice`, 4000); await ev(`[...document.querySelectorAll('.nl-visible-group .menu-item, .nl-visible-group [role=menuitem]')].find(i => i.textContent.trim() === '${label}').click(); true`); };
            const counts = () => ev(`({ goals: document.querySelectorAll('#group-table-view .nl-group-head.nl-goal').length, tasks: document.querySelectorAll('.dt-group-task').length, rows: document.querySelectorAll('#group-table-view .nl-row').length })`);
            if (!mobile) {
            await waitFor(`!!${menuBtn}`, `${at}the Group by menu`, 8000);
            check(/^Group by: Goal/.test(await word()), `${at}Group by reads Goal by default (a fresh browser groups by goal): ` + await word());
            check(await ev(`(() => { const b = ${menuBtn}, r = b.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1 && b.getAttribute('aria-label') === 'Group by: Goal'; })()`), `${at}the menu is on screen and named`);
            } else check(await ev(`!${menuBtn} || ${menuBtn}.getClientRects().length === 0`), `${at}the phone's Needs you draws no Group by menu (the v19 phone header has the count and Select only)`);
            let c = await counts();
            check(c.goals >= 1 && c.tasks === 0, `${at}Goal: a heading per goal and no task headings: ` + JSON.stringify(c));
            check(await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].some(r => /Story one/.test(r.textContent)) && [...document.querySelectorAll('#group-table-view .nl-row')].some(r => /Docs draft/.test(r.textContent))`), `${at}Goal: a task's files and the agents working on it are plain rows in the goal`);
            check(await ev(`document.querySelectorAll('#group-table-view .nl-subhead, #group-table-view .nl-section').length === 0`), `${at}Goal: one list, no sections and no Questions / To review / Other items subheads (task #22474)`);
            const under = await ev(`(() => { const head = [...document.querySelectorAll('#group-table-view .nl-group-head.nl-goal')].find(h => /Threaded Needs you/.test(h.textContent)), body = head && document.getElementById(head.querySelector('[data-ir-ctl=fold]').getAttribute('aria-controls')); return { rows: body ? [...body.querySelectorAll('.nl-row')].map(r => (/(Story one|Story two|Docs draft|Goal level|Which docs|Which branch|npm test)/.exec(r.textContent) || [])[1]).filter(Boolean).sort() : [], tasks: body ? [...body.querySelectorAll('.nl-task .nl-title')].map(t => (/#(\\d+)/.exec(t.textContent) || [])[1]).sort() : [] }; })()`);
            check(JSON.stringify(under.rows) === JSON.stringify(['Docs draft', 'Goal level', 'Story one', 'Story two', 'Which branch', 'Which docs', 'npm test']) && JSON.stringify(under.tasks) === JSON.stringify(['11', '12']), `${at}Goal: the goal's files, questions and its prompt sit in its head's fold, under their task rows (Show tasks On, the default): ` + JSON.stringify(under));
            if (mobile) check(await ev(`[...document.querySelectorAll('#group-table-view .nl-phone-chip')].map(b => b.textContent).join('|')`) === 'Group: Goal|Tasks: On', `${at}the phone says Group by and Show tasks as chips above the list (mock v4)`);
            { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/inbox-groups-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } }
            await snap('group-mode');
            if (!mobile) {
            await pick('None'); await waitFor(`document.querySelectorAll('#group-table-view .nl-group-head').length === 0`, `${at}None: the headings are gone`, 8000);
            c = await counts();
            check(c.goals === 0 && c.tasks === 0 && c.rows >= 10 && /^Group by: None/.test(await word()), `${at}None: no headings, every item a plain row, the menu says None: ` + JSON.stringify(c));
            check(await ev(`localStorage.getItem('coral-inbox-group-mode')`) === 'none', `${at}None is kept in this browser`);
            await pick('Goal'); await waitFor(`document.querySelectorAll('#group-table-view .nl-group-head.nl-goal').length >= 1`, `${at}Goal again: the headings are back`, 8000);
            check(await ev(`localStorage.getItem('coral-inbox-group-mode')`) === 'goal', `${at}Goal is kept too`);
            }
            // after a reload the choice is still there: the menu reads it back
            const afterReload = async (seed) => {
                await ev(`sessionStorage.setItem('keep-group-keys', '1'); ${seed}; true`);
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
                await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
                let v;
                if (mobile) { await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 10`, `${at}the rows after the reload`, 15000); v = (await ev(`document.querySelectorAll('#group-table-view .nl-group-head').length`)) > 0 ? 'Goal' : 'None'; }
                else { await waitFor(`!!${menuBtn}`, `${at}the Group by menu after the reload`, 15000); v = (await word()).replace(/^Group by:\s*/, '').replace('expand_more', '').trim(); }
                await ev(`sessionStorage.removeItem('keep-group-keys'); true`);
                return v;
            };
            if (!mobile) { // the reload drops the stubbed agents, so only the toolbar menu (not drawn on a phone) can show the kept choice
            check(await afterReload(`localStorage.setItem('coral-inbox-group-mode', 'goal')`) === 'Goal', `${at}a reload keeps Group by: Goal`);
            check(await afterReload(`localStorage.setItem('coral-inbox-group-mode', 'none')`) === 'None', `${at}a reload keeps Group by: None`);
            check(await afterReload(`localStorage.setItem('coral-inbox-group-mode', 'task')`) === 'Goal', `${at}an old Goal and task choice reads as Goal`);
            check(await afterReload(`localStorage.removeItem('coral-inbox-group-mode'); localStorage.setItem('coral-inbox-group-review-goal', 'true')`) === 'Goal', `${at}the old Group by goal key that was on is Goal`);
            check(await afterReload(`localStorage.removeItem('coral-inbox-group-mode'); localStorage.setItem('coral-inbox-group-review-goal', 'false')`) === 'None', `${at}the old key that was off is None`);
            check(await afterReload(`localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-group-review-goal')`) === 'Goal', `${at}neither key is Goal (the v19 default)`);
            check(await afterReload(`localStorage.setItem('coral-inbox-group-mode', 'none'); localStorage.setItem('coral-inbox-group-review-goal', 'true')`) === 'None', `${at}the new key wins over the old one`);
            }
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS Group by: Goal and None in the toolbar menu, kept, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
