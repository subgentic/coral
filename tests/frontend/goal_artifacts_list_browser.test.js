// A goal's Artifacts tab (task #23709): the team's shared Artifacts table pinned to the goal and grouped by task, shows only
// this goal's files, and, on the goal screen, the tab's count and its open list follow the goal's rollup while the list node survives a redraw. Real board and goals on the isolated dev server (removed again).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'gal-' + Date.now().toString(36);
    const S = `(window.__coralStatic || '/static/')`;
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + require('./helpers/row_mode_fixture').COMPACT });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await load('/');
        for (const [sid, jt] of [['orch', 'Orchestrator'], ['be', 'Backend Dev']]) assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: sid, job_title: jt })).status < 300);
        const goal = async title => { const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title, outcome: 'o', done_when: 'd' }); assert.equal(g.status, 201, JSON.stringify(g)); assert.equal((await api('PATCH', `/api/board/${B}/goals/${g.body.id}`, { subscriber_id: 'Operator', state: 'active' })).status, 200); return g.body.id; };
        const done = async (title, names, goalId) => {
            const t = await api('POST', `/api/board/${B}/tasks`, { title, body: 'x', assigned_to: 'be', created_by: 'orch', priority: 'medium', goal_id: goalId }); assert.ok(t.status < 300, JSON.stringify(t)); const id = t.body.id || t.body.task.id;
            assert.ok((await api('POST', `/api/board/${B}/tasks/claim`, { subscriber_id: 'be', task_id: id })).status < 300);
            const r = await api('POST', `/api/board/${B}/tasks/${id}/complete`, { subscriber_id: 'be', message: 'done', outcome: 'success', artifacts: names.map(n => ({ name: n, content: 'c ' + n })) }); assert.ok(r.status < 300, JSON.stringify(r)); return id;
        };
        const G = await goal('Ship it');
        await done('Write the report', ['report.md', 'notes.txt'], G);
        await done('Take the screenshots', Array.from({ length: 21 }, (_, i) => `shot-${String(i).padStart(2, '0')}.txt`), G);
        await done('Unrelated', ['other.md'], null);
        await ev(`import(${S} + 'state.js').then(m => { m.state.selectedTeam = ${JSON.stringify(B)}; return true; })`);
        const open = async (id) => { await load(`/team/${B}/goals/${id}`); await waitFor(`!!document.querySelector('#team-panel-goals #goal-tab-artifacts')`, 'the Artifacts tab', 15000); await ev(`document.querySelector('#team-panel-goals #goal-tab-artifacts').click(); true`); };
        const rows = () => ev(`document.querySelectorAll('#team-panel-goals .goal-artifacts-list .ia-table .ir-row[data-key]:not(.artifact-goal-head)').length`);

        console.log('1. The list is the shared Artifacts table: every file of the goal, grouped by task, only this goal\'s files');
        await open(G);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-artifacts-list .ia-table .ir-row[data-key]:not(.artifact-goal-head)').length === 23`, 'all 23 files', 15000);
        assert.equal(await ev(`document.querySelectorAll('#team-panel-goals .goal-artifacts-list .ia-table .artifact-goal-head').length`), 2, 'one head per task');
        assert.equal(await ev(`/Take the screenshots/.test(document.querySelector('#team-panel-goals .goal-artifacts-list').textContent) && /Write the report/.test(document.querySelector('#team-panel-goals .goal-artifacts-list').textContent)`), true, 'the heads are the tasks\' titles');
        assert.equal(await ev(`document.querySelector('#team-panel-goals .goal-artifacts-list').textContent.includes('other.md')`), false, 'only this goal\'s files');
        assert.equal(await ev(`!document.querySelector('#team-panel-goals .goal-file-summary, #team-panel-goals .goal-file-filters, #team-panel-goals .goal-decision-list')`), true, 'no old summary line, pill buttons or decision list');
        assert.equal(await ev(`!document.querySelector('#team-panel-goals .goal-artifacts-list .ia-table .ir-head [data-col=goal]')`), true, 'no Goal column: the page is the goal');
        console.log('   ✓');

        console.log('2. A phone shows the same rows with their fact strip');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await open(G);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-artifacts-list .ir-row[data-key]:not(.artifact-goal-head)').length === 23`, 'the files on a phone', 15000);
        assert.equal(await ev(`!!document.querySelector('#team-panel-goals .goal-artifacts-list .ir-mode-phone-meta')`), true, 'the phone metadata line');
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        console.log('   ✓');

        console.log('3. On the goal screen: the list node survives a redraw; a changed rollup refreshes the count and the open list');
        const G2 = await goal('Redraw me');
        await done('First', ['a.txt', 'b.txt', 'c.txt'], G2);
        await load(`/team/${B}/goals/${G2}`);
        await waitFor(`document.querySelector('#team-panel-goals #goal-tab-artifacts .goal-tab-count')?.textContent.trim() === '3'`, 'Artifacts 3', 15000);
        await ev(`document.querySelector('#team-panel-goals #goal-tab-artifacts').click(); true`);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-artifacts-list .ir-row[data-key]:not(.artifact-goal-head)').length === 3`, 'three files', 10000);
        await ev(`window.__hostBefore = document.querySelector('#team-panel-goals .goal-artifacts-host'); true`);
        assert.equal((await api('PATCH', `/api/board/${B}/goals/${G2}`, { subscriber_id: 'Operator', title: 'Redrawn goal' })).status, 200);
        await ev(`window.dispatchEvent(new Event('focus')); true`);
        await waitFor(`document.getElementById('goals-detail-title').textContent === 'Redrawn goal'`, 'the goal drawn again', 15000);
        assert.equal(await ev(`document.querySelector('#team-panel-goals .goal-artifacts-host') === window.__hostBefore`), true, 'the same list node, not a new one');
        assert.equal(await ev(`document.querySelectorAll('#team-panel-goals .goal-artifacts-list .ir-row[data-key]:not(.artifact-goal-head)').length`), 3, 'with its rows');
        await done('Second', ['d.txt', 'e.txt'], G2);
        await ev(`window.dispatchEvent(new Event('focus')); true`);
        await waitFor(`document.querySelector('#team-panel-goals #goal-tab-artifacts .goal-tab-count')?.textContent.trim() === '5'`, 'the count refreshed to 5', 15000);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-artifacts-list .ir-row[data-key]:not(.artifact-goal-head)').length === 5`, 'the open list refreshed to 5 files', 15000);
        assert.equal(await ev(`document.querySelector('#team-panel-goals #goal-tab-artifacts').getAttribute('aria-selected')`), 'true', 'still on the Artifacts tab');
        console.log('   ✓');
        console.log('PASS goal artifacts list: the shared table grouped by task, a phone fact strip, only the goal\'s files, the count and the open list follow the rollup');
        console.log('4. A file shared while the first read is still going shows up (#20945: a file shared as the goal page opened never showed, on a slow computer)');
        const G3 = await goal('Slow first read');
        await done('Only', ['early.txt'], G3);
        await load(`/team/${B}/goals/${G3}`);
        await waitFor(`!!document.querySelector('#team-panel-goals #goal-tab-artifacts')`, 'the Artifacts tab', 15000);
        await ev(`document.querySelector('#team-panel-goals #goal-tab-artifacts').click(); true`);
        await waitFor(`/early\\.txt/.test(document.querySelector('#team-panel-goals .goal-artifacts-list')?.textContent || '')`, 'early.txt', 10000);
        await done('Later', ['late.txt'], G3);
        await ev(`window.dispatchEvent(new Event('focus')); true`);
        await waitFor(`/late\\.txt/.test(document.querySelector('#team-panel-goals .goal-artifacts-list').textContent)`, 'late.txt after the refresh', 15000);
        console.log('   ✓');
        console.log('N. A goal with no artifacts says how a file gets there (#10157)');
        const empty = await goal('Nothing yet');
        await open(empty);
        await waitFor(`/No artifacts yet/.test(document.querySelector('#team-panel-goals .goal-artifacts-list')?.textContent || '')`, 'the empty line', 15000);
        const emptyLine = await ev(`document.querySelector('#team-panel-goals .goal-artifacts-list').textContent`);
        assert.ok(/No artifacts yet\. An agent shares a file when it finishes a task with one\./.test(emptyLine), emptyLine);
        console.log('   ✓');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
