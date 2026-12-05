const { COMPACT: ROW_MODE_PRELOAD } = require('./helpers/row_mode_fixture');
// The backlog of goals in the dashboard (task #23898, the approved mock of #23899), against the REAL routes of an isolated dev server: Active shows no backlog (task #24446); under All a proposed goal reads "Backlog" in its own section under the active goals, its
// tasks "Waits for start"; Start goal is one click and a line says who was told; Move to backlog is refused while a task is in progress, naming it, and otherwise moves at once with Undo; New goal has
// Add to backlog beside Start goal. 1280 and 390 px; CORAL_SCREENSHOT_DIR keeps a shot of each step.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { SHOW_ALL_GOALS } = require('./helpers/goals_stub');
const BASE = require('./test_base').BASE;
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;
const panel = '#team-panel-goals';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const boards = [];
    const shot = async n => { if (!SHOTS) return; await settle(200); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const texts = sel => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => e.textContent.replace(/\\s+/g, ' ').trim())`);
    const row = title => `[...document.querySelectorAll('${panel} .goal-decision-head')].find(r => r.querySelector('.goal-decision-title')?.textContent === ${JSON.stringify(title)})`;
    const card = title => `${row(title)}?.closest('.goal-decision-card')`;
    const press = (scope, label) => ev(`[...(${scope}).querySelectorAll('button, [role=menuitem]')].find(b => b.textContent.trim() === ${JSON.stringify(label)}).click(); true`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + ROW_MODE_PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const board = `goals-backlog-${w}-${Date.now() % 1000000}`; boards.push(board);
            const api = (method, path, body) => ev(`fetch('/api/board/${board}${path}', { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }))`);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            for (const [id, role] of [['Orchestrator', 'Orchestrator'], ['DevOps', 'DevOps'], ['Backend Dev', 'Backend Dev']]) { const s = await api('POST', '/subscribe', { subscriber_id: id, job_title: role }); assert.ok(s.status < 300, `subscribe ${id}: ${JSON.stringify(s)}`); }
            const made = async body => { const r = await api('POST', '/goals', { subscriber_id: 'Operator', ...body }); assert.equal(r.status, 201, JSON.stringify(r)); return r.json.id; };
            await made({ title: 'Reviews read cleanly', done_when: 'a review opens on its file' });
            const waiting = await made({ title: 'Deploys start from one click', done_when: 'a deploy starts only from the workflow', state: 'proposed' });
            const ids = [];
            for (const [title, assigned_to] of [['One approve button starts the run', 'DevOps'], ['Refuse a deploy nobody approved', 'Backend Dev'], ['Walk a deploy on a test install', '']]) {
                const t = await api('POST', '/tasks', { subscriber_id: 'Operator', title, goal_id: waiting, ...(assigned_to ? { assigned_to } : {}) });
                assert.ok(t.status < 300, JSON.stringify(t)); ids.push(t.json.id);
            }
            await ev(`window.switchNavTab('agents'); window.openTeamPage(${JSON.stringify(board)}, { tab: 'goals' }); true`);
            await waitFor(`document.querySelectorAll('${panel} .goal-decision-head').length >= 1`, `${w}: the tab opens`, 15000); await settle(300);
            assert.equal(await ev(`!!${row('Deploys start from one click')} || !!document.querySelector('${panel} .goal-section')`), false, `${w}: the tab opens on Active, which shows no backlog (task #24446)`);
            await ev(SHOW_ALL_GOALS);
            await waitFor(`!!${row('Deploys start from one click')}`, `${w}: All shows the backlog goal`, 15000);

            // the list: two sections, the backlog quieter
            assert.deepEqual(await texts(`${panel} .goal-section b`), ['Active', 'Backlog'], `${w}: the two sections`);
            assert.match((await texts(`${panel} .goal-section-backlog`))[0], /Backlog\s*1\s*Tasks here are held until you start the goal\./);
            const head = await ev(`(() => { const r = ${row('Deploys start from one click')}; return { status: r.querySelector('.ir-status .chip')?.textContent.trim(), held: r.querySelector('.goal-held-count')?.textContent.trim() ?? null }; })()`);
            assert.equal(head.status, 'Backlog', `${w}: ${JSON.stringify(head)}`);
            if (!mobile) assert.equal(head.held, '3 held');
            await shot(`${w}-1-list`);
            const high = sel => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => Math.round(e.getBoundingClientRect().height))`); // the mock's density: goal rows 38 px, held tasks 34 px at 1280 (task #23898)
            if (!mobile) assert.ok((await high(`${panel} .goal-decision-head`)).every(h => h >= 36 && h <= 42), `${w}: goal rows are about 38 px: ${await high(`${panel} .goal-decision-head`)}`);
            await ev(`${row('Deploys start from one click')}.querySelector('.ir-fold').click(); true`);
            await waitFor(`${card('Deploys start from one click')}.querySelectorAll('.gl-held').length === 3`, `${w}: three held tasks`, 10000);
            const held = await ev(`[...${card('Deploys start from one click')}.querySelectorAll('.gl-held')].map(r => r.textContent.replace(/\\s+/g, ' '))`);
            assert.ok(held.every(t => /Waits for start/.test(t)), `${w}: ${JSON.stringify(held)}`);
            assert.ok(held.some(t => /No one yet/.test(t)), `${w}: the task nobody has: ${JSON.stringify(held)}`);
            await shot(`${w}-2-open`);
            const heldHigh = await ev(`[...${card('Deploys start from one click')}.querySelectorAll('.gl-held')].map(e => Math.round(e.getBoundingClientRect().height))`);
            if (!mobile) assert.ok(heldHigh.every(h => h >= 38 && h <= 40), `${w}: held tasks use shared 38px Compact rows: ${heldHigh} ${await ev(`(() => { const r = ${card('Deploys start from one click')}.querySelector('.gl-held'); return r.className + ' | ' + getComputedStyle(r).gridTemplateRows + ' | ' + [...r.querySelectorAll('*')].map(e => (e.className.toString().slice(0,14)) + ':' + Math.round(e.getBoundingClientRect().height)).join(' '); })()`)}`);
            else { const inRow = await ev(`(() => { const b = ${card('Deploys start from one click')}.querySelector('.goals-start').getBoundingClientRect(), r = ${row('Deploys start from one click')}.getBoundingClientRect(); const t = ${row('Deploys start from one click')}.querySelector('.ir-name').getBoundingClientRect(); return { h: Math.round(b.height), inside: b.top >= r.top && b.bottom <= r.bottom, top: Math.round(b.top - r.top), beside: b.top < t.bottom && b.left >= t.right, x: Math.round(b.left), title: Math.round(t.width), fits: t.width >= 0 && (() => { const n = ${row('Deploys start from one click')}.querySelector('.ir-name'); return n.scrollWidth <= n.clientWidth + 1; })(), row: Math.round(r.height) }; })()`); assert.ok(inRow.top >= 12 && inRow.top <= 24 && inRow.x >= 280 && inRow.title >= 180 && inRow.fits && inRow.beside && inRow.row >= 84 && inRow.row <= 120, `${w}: Start sits beside the title at the top of its row (shared Normal: title, progress, then state and team as a Needs you goal head, task #24522): ${JSON.stringify(inRow)}`); inRow.top = inRow.beside = inRow.row = inRow.x = inRow.title = inRow.fits = undefined; assert.deepEqual({ h: inRow.h, inside: inRow.inside }, { h: 36, inside: true }, `${w}: Start goal is 36 px inside the goal's row: ${JSON.stringify(inRow)}`); }

            // Start goal: one click, no dialog, a line naming who was told
            if (mobile) await ev(`${card('Deploys start from one click')}.querySelector('.goals-start').click(); true`);
            else { await ev(`${row('Deploys start from one click')}.querySelector('.ir-name').focus(); true`); await shot(`${w}-3-hover`); await press(row('Deploys start from one click'), 'Start goal'); }
            await waitFor(`[...document.querySelectorAll('.toast')].some(t => /Started\\. Told: /.test(t.textContent))`, `${w}: who was told`, 10000);
            assert.equal(await ev(`!!document.querySelector('dialog[open]')`), false, 'one click: no dialog');
            const line = (await texts('.toast')).find(t => /Started\./.test(t));
            assert.match(line, /Told: DevOps, Backend Dev and the Orchestrator\. 1 task has no one yet and is in the team's queue\./);
            await waitFor(`${row('Deploys start from one click')}?.querySelector('.ir-status .chip')?.textContent.trim() === 'Active'`, `${w}: it is Active`, 10000);
            await waitFor(`document.querySelectorAll('${panel} .goal-section').length === 0 && ${card('Deploys start from one click')}.querySelectorAll('.gl-held').length === 0`, `${w}: nothing is held`, 10000);
            await shot(`${w}-4-started`);

            // its page keeps the line
            await ev(`${row('Deploys start from one click')}.querySelector('.ir-name').click(); true`);
            await waitFor(`/Started just now\\. Told: /.test(document.querySelector('${panel} .goal-started-note')?.textContent || '')`, `${w}: the line is at the top of the goal's page`, 10000);
            await shot(`${w}-5-page-started`);

            // Move to backlog is refused while a task is in progress
            const claim = await api('POST', '/tasks/claim', { subscriber_id: 'DevOps', task_id: ids[0] });
            assert.ok(claim.status < 300, JSON.stringify(claim));
            const toBacklog = async () => { await ev(`document.querySelector('${panel} .goal-head-actions .task-more-btn').click(); true`); await waitFor(`!!document.querySelector('.goals-to-backlog')`, 'the menu', 5000); await ev(`document.querySelector('.goals-to-backlog').click(); true`); };
            await toBacklog();
            await waitFor(`!!document.querySelector('.goal-backlog-dialog[open] .goal-backlog-refused li')`, `${w}: the refusal`, 10000);
            const refusal = (await texts('.goal-backlog-refused'))[0];
            assert.match(refusal, /can't move to the backlog yet\. 1 of its tasks is in progress:/);
            assert.ok(refusal.includes(`task #${ids[0]} One approve button starts the run · DevOps`), refusal);
            await shot(`${w}-6-refused`);
            await press(`document.querySelector('.goal-backlog-dialog')`, 'OK');
            const done = await api('POST', `/tasks/${ids[0]}/complete`, { subscriber_id: 'DevOps', message: 'done' });
            assert.ok(done.status < 300, JSON.stringify(done));

            // with nothing in progress it moves at once, and Undo takes it back
            await toBacklog();
            await waitFor(`!!document.querySelector('.goal-backlog-dialog[open] .goal-backlog-moved')`, `${w}: moved`, 10000);
            assert.match((await texts('.goal-backlog-moved'))[0], /^Moved to the backlog\. Its 2 open tasks are held\. Told: Backend Dev and the Orchestrator, so they do not start them\.$/);
            await shot(`${w}-7-moved`);
            await press(`document.querySelector('.goal-backlog-dialog')`, 'OK');
            await waitFor(`/This goal is in the backlog\\. Its 2 tasks are held/.test(document.querySelector('${panel} .goal-backlog-note')?.textContent || '')`, `${w}: the page says it`, 10000);
            await waitFor(`document.querySelectorAll('${panel} .tasks-held').length === 2`, `${w}: the page's tasks wait`, 10000);
            await shot(`${w}-8-page-backlog`);
            await ev(`document.querySelector('${panel} .goal-head-actions .goals-start').click(); true`);
            await waitFor(`!!document.querySelector('${panel} .goal-started-note')`, `${w}: started from its page`, 10000);
            await toBacklog();
            await waitFor(`!!document.querySelector('.goal-backlog-dialog[open]')`, `${w}: moved again`, 10000);
            await press(`document.querySelector('.goal-backlog-dialog')`, 'Undo');
            await waitFor(`!document.querySelector('${panel} .goal-backlog-note:not(.goal-started-note)') && !document.querySelector('${panel} .goals-start')`, `${w}: Undo`, 10000);

            // New goal, straight into the backlog
            await ev(`window.history.back(); true`);
            await waitFor(`!!document.querySelector('${panel} .goals-new')`, `${w}: the list`, 8000);
            await ev(`document.querySelector('${panel} .goals-new').click(); true`);
            await waitFor(`!!document.querySelector('dialog.goals-dialog[open] .goal-add-backlog')`, `${w}: Add to backlog`, 10000);
            assert.deepEqual((await texts('dialog.goals-dialog .goals-actions .btn')).filter(t => t !== 'Preview'), ['Cancel', 'Add to backlog', 'Start goal']);
            if (mobile) { const ys = await ev(`[...document.querySelectorAll('dialog.goals-dialog .goals-actions .btn')].map(b => Math.round(b.getBoundingClientRect().top))`); assert.equal(new Set(ys).size, 1, `${w}: the actions are one row: ${ys}`); }
            await ev(`document.getElementById('goal-new-title').value = 'Kept for later'; document.getElementById('goal-new-title').dispatchEvent(new Event('input', { bubbles: true })); true`);
            await shot(`${w}-9-new-goal`);
            await ev(`document.querySelector('dialog.goals-dialog .goal-add-backlog').click(); true`);
            await waitFor(`!document.querySelector('dialog.goals-dialog')`, `${w}: the dialog closes`, 10000);
            await waitFor(`${row('Kept for later')}?.querySelector('.ir-status .chip')?.textContent.trim() === 'Backlog'`, `${w}: it is in the backlog`, 10000);
            const listed = await api('GET', '/goals?state=proposed');
            assert.ok(listed.json.goals.some(g => g.title === 'Kept for later'), JSON.stringify(listed.json));
            if (mobile) { // a long title beside Start wraps to two lines with an ellipsis, as the approved mock draws it (round 5)
                const long = 'Make every deploy start from one reviewed approval so that nobody has to ask which release is the one that was checked last';
                await made({ title: long, state: 'proposed' });
                await ev(`window.dispatchEvent(new Event('focus')); document.dispatchEvent(new CustomEvent('coral:goals-changed')); true`);
                await waitFor(`!!${row(long)}`, `${w}: the long goal is listed`, 10000);
                await ev(`${row(long)}.querySelector('.ir-fold').click(); true`);
                await waitFor(`${row(long)}.closest('.goal-decision-card')?.classList.contains('is-collapsed') === false`, `${w}: it is open`, 5000);
                const lines = await ev(`(() => { const n = ${row(long)}.querySelector('.ir-name'), one = ${row('Reviews read cleanly')}.querySelector('.ir-name').getBoundingClientRect().height; return { lines: Math.round(n.getBoundingClientRect().height / one), clipped: n.scrollHeight > n.clientHeight + 1 }; })()`);
                assert.deepEqual(lines, { lines: 2, clipped: true }, `${w}: the long title is two lines with the rest cut off: ${JSON.stringify(lines)}`);
            }
            assert.equal(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), true, `${w}: nothing runs off the side`);
            console.log(`PASS ${w}: the backlog section, held tasks, Start goal, Move to backlog, Add to backlog`);
        }
    } finally { await removeBoards(ev, boards).catch(() => {}); await client.close(); }
})().catch(err => { console.error(err); process.exit(1); });
