// The goal page's Tasks list (task #27998, the Operator on preview bf69c42b96: "The goals here has some overlapping issues"): on a row's
// line the file count (the paperclip and 1, 12 or 123) and the '—' of a task with none ran under the assignee's avatar. The count has its
// own room, a gap before the avatar, however many digits it has. Real board, goal, tasks and files on the isolated dev server (removed
// again); the team page's goal and the Inbox's, at 1280 and 390. Each count's glyphs (a Range over its cell, so text that spills out of
// a narrow cell counts) and the avatar's circle must not touch on the same line.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const B = 'gf-' + Date.now().toString(36);
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // three digits: the task list says 123 files for the third task (a real completion takes at most 32); every other field is the server's
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const real = window.fetch; window.fetch = async (...a) => { const r = await real(...a); const u = String(a[0] && a[0].url || a[0]); if (!/\\/tasks(\\?|$)/.test(u)) return r; const j = await r.clone().json().catch(() => null); if (!j) return r; let hit = false; const walk = o => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { if (o.title === 'A hundred and twenty-three files' && 'artifact_count' in o) { o.artifact_count = 123; hit = true; } Object.values(o).forEach(walk); } }; walk(j); return hit ? new Response(JSON.stringify(j), { status: r.status, headers: r.headers }) : r; }; })()` });
        await load('/');
        for (const [sid, jt] of [['orch', 'Orchestrator'], ['be', 'Backend Dev']]) assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: sid, job_title: jt })).status < 300);
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Files beside the avatar', outcome: 'Counts have room', done_when: 'No overlap' }); assert.equal(g.status, 201);
        const G = g.body.id;
        assert.equal((await api('PATCH', `/api/board/${B}/goals/${G}`, { subscriber_id: 'Operator', state: 'active' })).status, 200);
        let k = 0; const uri = () => 'coral://artifacts/' + (++k).toString(16).padStart(64, '0');
        for (const [title, n] of [['One file', 1], ['Twelve files', 12], ['A hundred and twenty-three files', 3], ['No files at all', 0]]) { // a completion takes at most 32 files: the 123 is the list's count for the third (below)
            const t = await api('POST', `/api/board/${B}/tasks`, { title, body: 'x', created_by: 'orch', priority: 'medium', assigned_to: 'be', goal_id: G }); assert.ok(t.status < 300, JSON.stringify(t));
            const id = t.body.id || t.body.task.id;
            assert.ok((await api('POST', `/api/board/${B}/tasks/claim`, { subscriber_id: 'be', task_id: id })).status < 300);
            const r = await api('POST', `/api/board/${B}/tasks/${id}/complete`, { subscriber_id: 'be', message: 'done', outcome: 'success', artifacts: Array.from({ length: n }, (_, i) => ({ name: `file-${i}.md`, uri: uri() })) }); assert.ok(r.status < 300, JSON.stringify(r));
        }
        for (const [where, url] of [['team page', `/team/${B}/goals/${G}`], ['Inbox', `/inbox/goals/${B}/${G}`]]) {
            const host = where === 'Inbox' ? '#inbox-page' : '#team-panel-goals';
            for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
                const at = `${where} at ${w}px: `;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
                await load(url);
                await waitFor(`!!document.querySelector('${host} .goal-tasks-bar')`, at + 'the Tasks tab', 15000);
                await ev(`document.querySelector('${host} .goal-tasks-bar [data-filter="all"]')?.click(); true`); // the tab opens on Open; the four are completed
                await waitFor(`document.querySelectorAll('${host} .ir-row[data-task-id]').length === 4`, at + 'the four tasks', 15000);
                await new Promise(r => setTimeout(r, 100)); // sleep-ok: one settle after the list is drawn
                await ev(`document.activeElement?.blur(); true`);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 0, y: 0 });
                const presentation = await ev(`(() => {
                    const host = document.querySelector('${host}');
                    const names = [...host.querySelectorAll('.tasks-rows .ir-name')];
                    const bar = host.querySelector('.goal-tasks-bar');
                    const search = bar.querySelector('input');
                    const b = bar.getBoundingClientRect(), r = search.getBoundingClientRect();
                    return { decorations: names.map(n => getComputedStyle(n).textDecorationLine),
                        empty: [...host.querySelectorAll('.ir-mode-details .tasks-files-placeholder')].map(n => getComputedStyle(n).visibility),
                        searchFits: !search.getClientRects().length || (r.top >= b.top && r.bottom <= b.bottom),
                        topGap: parseFloat(getComputedStyle(bar).marginTop) };
                })()`);
                assert.ok(presentation.decorations.every(d => d === 'none'), at + 'task title and inline task number have no resting underline');
                assert.ok(presentation.empty.every(v => v === 'hidden'), at + 'zero-file dash is hidden in two-line rows');
                assert.ok(presentation.searchFits && presentation.topGap >= 8, at + 'search border fits in its toolbar with top spacing');
                const rows = await ev(`(() => {
                    const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
                    const glyphs = e => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return b.width ? b : null; };
                    return [...document.querySelectorAll('${host} .ir-row[data-task-id]')].map(row => {
                        const name = row.querySelector('.ir-name')?.textContent.replace(/\\s+/g, ' ').trim().slice(0, 40);
                        const dot = [...row.querySelectorAll('.ir-agent-dot')].find(vis);
                        const files = [...row.querySelectorAll('button.ir-files, [data-col=files]')].filter(vis).map(e => ({ text: e.textContent.trim(), box: glyphs(e) })).filter(f => f.box && f.text);
                        const nm = [...row.querySelectorAll('.ir-side .ir-agent-name')].find(vis), chip = [...row.querySelectorAll('.ir-side .ir-status .chip')].find(vis);
                        const who = nm && chip ? { name: glyphs(nm), chip: chip.getBoundingClientRect() } : null;
                        const d = dot && dot.getBoundingClientRect();
                        return { name, who: who && who.name && { nr: who.name.right, nt: who.name.top, nb: who.name.bottom, cl: who.chip.left, ct: who.chip.top, cb: who.chip.bottom }, dot: d && { l: d.left, r: d.right, t: d.top, b: d.bottom }, files: files.map(f => ({ text: f.text, l: f.box.left, r: f.box.right, t: f.box.top, b: f.box.bottom })) };
                    });
                })()`);
                const counts = rows.flatMap(r => r.files.map(f => f.text));
                if (!mobile && !['1', '12', '123'].every(n => counts.includes(n))) problems.push(`${at}the counts 1, 12 and 123 are on the rows: ${JSON.stringify(counts)}`);
                let seen = 0;
                for (const row of rows) {
                    if (!row.dot) continue;
                    for (const f of row.files) {
                        const sameLine = f.t < row.dot.b - 1 && f.b > row.dot.t + 1;
                        if (!sameLine) continue;
                        seen++;
                        const gap = f.r <= row.dot.l ? row.dot.l - f.r : f.l >= row.dot.r ? f.l - row.dot.r : -1;
                        if (gap < 4) problems.push(`${at}"${row.name}": the count "${f.text}" (${Math.round(f.l)}..${Math.round(f.r)}) and the avatar (${Math.round(row.dot.l)}..${Math.round(row.dot.r)}) need a gap of 4 px or more, it is ${gap < 0 ? 'overlapping' : Math.round(gap) + ' px'}`);
                    }
                }
                for (const row of rows) {
                    const w = row.who;
                    if (w && w.nt < w.cb - 1 && w.nb > w.ct + 1 && w.cl >= w.nr - 20 && w.cl - w.nr < 4) problems.push(`${at}"${row.name}": the agent's name ends at ${Math.round(w.nr)} and the status chip starts at ${Math.round(w.cl)}: they need a gap of 4 px or more`);
                }
                const lefts = rows.filter(r => r.dot).map(r => Math.round(r.dot.l));
                if (!mobile && new Set(lefts).size > 1) problems.push(`${at}the avatar starts at one x on every row, whatever the count's digits: ${JSON.stringify(lefts)}`);
                console.log(`${at}${seen} count(s) on an avatar's line checked`);
                await shot(`goal-tasks-files-${where.replace(/\W+/g, '-')}-${w}`);
            }
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS goal_tasks_files_avatar');
    } finally {
        await removeBoards(ev, [B]).catch(() => {});
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
