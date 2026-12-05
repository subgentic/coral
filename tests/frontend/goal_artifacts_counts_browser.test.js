// A goal's Artifacts tab counts only the goal's files (task #24449, the Operator 12-05 on goal #376): the tab said Artifacts 5 while its
// chips read All 9381, For review 2, Saved 7, Dismissed 36 and the select All 9381, the whole team's counts. The goal page asks the
// list with scope=goal, and the chips, the select and the tab agree. A real board, goal and tasks on the isolated dev server; the
// team's list answers are dressed as a big library (9381 files, its own tag counts) unless the read is scoped to the goal, where the
// goal's own count stays and its one file for review is counted. The server's half is TestScopeGoalCountsOnlyTheGoalsFiles. At 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'gac-' + Date.now().toString(36);
    const shot = require('./helpers/scene_shots')(Page, 'goal-artifacts-counts');
    const problems = [];
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // the team's big library: a read of the team's list that is not scoped to the goal answers the library's counts; a scoped one keeps the goal's own count and its tag
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const real = window.fetch; window.fetch = async (u, o) => { const s = String(u); const r = await real(u, o);
            if (!/\\/api\\/board\\/${B}\\/artifacts\\?/.test(s) || (o && o.method && o.method !== 'GET') || !r.ok) return r;
            const d = await r.clone().json(); const scoped = /[?&]scope=goal(&|$)/.test(s);
            if (scoped) d.tag_counts = { 'for review': 1 }; else { d.all = 9381; d.tag_counts = { 'for review': 9, saved: 7, ignored: 36 }; }
            return new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } }); }; })();` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await load('/');
        for (const [sid, jt] of [['orch', 'Orchestrator'], ['be', 'Backend Dev']]) assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: sid, job_title: jt })).status < 300);
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Count my files', outcome: 'o', done_when: 'd' }); assert.equal(g.status, 201, JSON.stringify(g));
        assert.equal((await api('PATCH', `/api/board/${B}/goals/${g.body.id}`, { subscriber_id: 'Operator', state: 'active' })).status, 200);
        const done = async (title, names, goalId) => {
            const t = await api('POST', `/api/board/${B}/tasks`, { title, body: 'x', assigned_to: 'be', created_by: 'orch', priority: 'medium', goal_id: goalId }); assert.ok(t.status < 300, JSON.stringify(t)); const id = t.body.id || t.body.task.id;
            assert.ok((await api('POST', `/api/board/${B}/tasks/claim`, { subscriber_id: 'be', task_id: id })).status < 300);
            assert.ok((await api('POST', `/api/board/${B}/tasks/${id}/complete`, { subscriber_id: 'be', message: 'done', outcome: 'success', artifacts: names.map(n => ({ name: n, content: 'c ' + n })) })).status < 300);
        };
        await done('Measure', ['a.md', 'b.md', 'c.md'], g.body.id);
        await done('Report', ['d.md', 'e.md'], g.body.id);
        await done('Elsewhere', ['x.md', 'y.md', 'z.md', 'w.md'], null);

        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await load(`/team/${B}/goals/${g.body.id}`);
            await waitFor(`document.querySelector('#team-panel-goals #goal-tab-artifacts .goal-tab-count')?.textContent.trim() === '5'`, `${tag}: the tab says Artifacts 5`, 15000);
            await ev(`document.querySelector('#team-panel-goals #goal-tab-artifacts').click(); true`);
            await waitFor(`document.querySelectorAll('#team-panel-goals .goal-artifacts-list .ir-row[data-key]:not(.artifact-goal-head)').length === 5`, `${tag}: the goal's five files`, 15000);
            await waitFor(`[...document.querySelectorAll('#team-panel-goals .goal-artifacts-host button, #team-panel-goals .goal-artifacts-host option')].some(b => /^\\s*For review\\s*\\d/.test(b.textContent))`, `${tag}: the For review chip`, 10000).catch(e => problems.push(e.message.slice(0, 200)));
            const got = await ev(`(() => { const words = [...document.querySelectorAll('#team-panel-goals .goal-artifacts-host button, #team-panel-goals .goal-artifacts-host option')].map(b => b.textContent.replace(/\\s+/g, ' ').trim()).filter(t => /^(All|For review|Saved|Dismissed) \\d/.test(t));
                return { words, badge: document.querySelector('#team-panel-goals #goal-tab-artifacts .goal-tab-count')?.textContent.trim() }; })()`);
            await shot(`goal-tab-${w}`);
            check(got.words.length > 0 && got.words.filter(t => t.startsWith('All ')).every(t => t === 'All ' + got.badge), `${tag}: every All count is the tab's ${got.badge}: ${JSON.stringify(got.words)}`);
            check(got.words.includes('For review 1') && !got.words.some(t => /^(Saved|Dismissed) /.test(t)), `${tag}: For review counts the goal's one file; no Saved or Dismissed from the team: ${JSON.stringify(got.words)}`);
            check(!got.words.some(t => /9381|\b9\b|\b36\b/.test(t)), `${tag}: no team-wide number: ${JSON.stringify(got.words)}`);
        }
    } finally {
        await removeBoards(ev, [B]).catch(() => {});
        await client.close();
    }
    assert.deepEqual(problems, [], 'the goal\'s Artifacts counts:\n  ' + problems.join('\n  '));
    console.log('PASS goal_artifacts_counts: a goal\'s Artifacts chips, select and tab count only its files at 1280 and 390, not the team\'s library');
})().catch(e => { console.error(e); process.exit(1); });
