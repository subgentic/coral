// #11549 (the operator, from a phone; replaces #10604's and #11224's row chip): a row of the team's Goals tab has no Close goal button (closing is on the goal's own page, where the person can see what it did);
// #15833: phone cards prefix the title with #ID, allow two title lines, and put state/task counts below; desktop keeps its Tasks column.
// A real board on the isolated dev server (removed again), at 1280, 390, 320 and 390 at 200% text.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const B = 'goal-ready-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const api = (method, path, body) => ev(`fetch('/api/board/${B}' + ${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile, big] of [[1280, false, false], [390, true, false], [320, true, false], [390, true, true]]) { // the last: a 390 px phone at 200% text
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            if (w === 1280) {
                assert.ok((await api('POST', '/subscribe', { subscriber_id: 'Boss', job_title: 'Orchestrator' })).status < 300);
                const gDone = await api('POST', '/goals', { subscriber_id: 'Operator', title: 'Ship the pilot', done_when: 'it is shipped' }); assert.equal(gDone.status, 201);
                const gLong = await api('POST', '/goals', { subscriber_id: 'Operator', title: 'A long goal title that has to wrap on a phone', done_when: 'it is done' }); assert.equal(gLong.status, 201);
                const gOpen = await api('POST', '/goals', { subscriber_id: 'Operator', title: 'Keep going' }); assert.equal(gOpen.status, 201);
                const idLong = gLong.json.id || gLong.json.goal.id, idDone = gDone.json.id || gDone.json.goal.id, idOpen = gOpen.json.id || gOpen.json.goal.id;
                for (const [goal, title, finish] of [[idDone, 'Task A', true], [idDone, 'Task B', true], [idLong, 'Task L', true], [idOpen, 'Task C', false]]) {
                    const t = await api('POST', '/tasks', { subscriber_id: 'Operator', title, goal_id: goal, assigned_to: 'Boss', created_by: 'Operator', priority: 'medium' }); assert.ok(t.status < 300, JSON.stringify(t));
                    if (!finish) continue;
                    const id = t.json.id || t.json.task.id;
                    assert.ok((await api('POST', '/tasks/claim', { subscriber_id: 'Boss', task_id: id })).status < 300);
                    assert.ok((await api('POST', `/tasks/${id}/complete`, { subscriber_id: 'Boss', message: 'done', outcome: 'success' })).status < 300);
                }
            }
            await ev(`window.switchNavTab('agents'); window.openTeamPage(${JSON.stringify(B)}, { tab: 'goals' }); true`);
            await waitFor(`document.querySelectorAll('#team-panel-goals .goal-decision-head').length >= 2`, `${w}: the goals`, 20000);
            if (big) { await ev(`document.documentElement.style.fontSize = '32px'; true`); await new Promise(r => setTimeout(r, 400)); } // sleep-ok: layout settles after the text size changes
            // The Goals tab draws the shared Goals ledger rows (dec941ea7f): a goal is a .goal-decision-head with its #ID, title, state chip and done/all tasks.
            const rows = await ev(`[...document.querySelectorAll('#team-panel-goals .goal-decision-head')].map(r => { const p = r.querySelector('.goal-decision-title'), name = r.querySelector('.ir-name'), id = r.querySelector('.goal-decision-id'), prog = r.querySelector('.goal-decision-task-progress'), rg = document.createRange(), lines = (rg.selectNodeContents(p), new Set([...rg.getClientRects()].filter(q => q.width > 0).map(q => Math.round(q.top))).size), shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
                return { title: p.textContent.trim(), numbered: shown(id) && /^goal #\\d+$/.test(id.innerText.trim()), chips: r.querySelectorAll('button.goals-ready-close').length, text: r.textContent.replace(/\\s+/g, ' '), lines, clipped: name.scrollWidth > name.clientWidth + 1 || name.scrollHeight > name.clientHeight + 1, clamp: [p, name].map(e => getComputedStyle(e).webkitLineClamp).find(c => c && c !== 'none') || 'none', state: (r.querySelector('.goal-decision-state') || {}).textContent || '', progress: shown(prog) ? prog.textContent.replace(/\\s+/g, ' ').trim() : null, column: !!prog && prog.getAttribute('data-col') === 'progress' }; })`);
            const by = t => rows.find(r => r.title.startsWith(t));
            const done = by('Ship the pilot'), long = by('A long goal'), open = by('Keep going');
            assert.ok(done && long && open, `${w}: the goals are listed: ${JSON.stringify(rows)}`);
            for (const r of rows) assert.equal(r.chips, 0, `${w}: no Close goal button on a row (closing is on the goal's page): ${JSON.stringify(r)}`);
            assert.ok(!/Close goal/.test(rows.map(r => r.text).join(' ')), `${w}: no row says Close goal`);
            if (mobile) { // #15833: a numbered, two-line title above state and done/all, without the outcome line
                assert.ok(rows.every(r => !r.numbered && r.clamp === '2'), `${w}: titles (no number drawn, task #24522) allow two lines: ${JSON.stringify(rows)}`);
                assert.match(done.text, /2\/2/, `${w}: a finished goal says its tasks, done of all: ${JSON.stringify(done)}`);
                assert.match(open.text, /0\/1/, `${w}: an open goal says done of all: ${JSON.stringify(open)}`);
                assert.match(long.text, /1\/1/, `${w}: ${JSON.stringify(long)}`);
                assert.ok(rows.every(r => /^(Active|Done|Blocked|Backlog|Dropped)$/.test(r.state.trim())), `${w}: every row says its state: ${JSON.stringify(rows.map(r => r.state))}`);
            } else {
                assert.ok(done.column, `${w}: a computer has the Tasks column (the progress is a cell of the row, not a second line): ${JSON.stringify(done)}`);
                assert.match(done.progress || '', /^2\/2 tasks$/, `${w}: the Tasks column is shown: ${JSON.stringify(done)}`);
            }
            await ev(`[...document.querySelectorAll('#team-panel-goals .goal-decision-head')].find(r => r.textContent.includes('Ship the pilot')).querySelector('.ir-name').click(); true`);
            await waitFor(`!!document.querySelector('#team-panel-goals .goals-page, #team-panel-goals .goals-back')`, `${w}: the goal's own page opens`, 8000);
            await ev(`(document.querySelector('#team-panel-goals .goals-back') || {click() {}}).click(); true`);
            await waitFor(`document.querySelectorAll('#team-panel-goals .goal-decision-head').length >= 2`, `${w}: back on the list`, 8000);
            if (big) await ev(`document.documentElement.style.fontSize = ''; true`);
        }
        console.log('\nPASS goal cards preserve state, task counts and opening at desktop/phone/200% text');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
