// Task #23711 (goal #347; Operator 2026-12-02: "get the data inside the goals and the tasks to use the shared library"): every list on a task's page is rows of the shared library. Artifacts is the team
// Artifacts tab's table (inbox_artifacts_table.js: the same header columns, scoped to the task), and the web addresses on the task's result are rows of it, not plain lines above it; Blocked by and
// Follow-ups are the team Tasks tab's rows (team_tasks_rows.js), a dependency's condition a context line under its title. No page-local table or list markup is left. 1280 and 390, light and dark;
// the board and tasks are real, the task's dependencies, follow-ups, evidence and the file list are stubbed on the page. With CORAL_SCREENSHOT_DIR set it saves each view beside the team tab it matches.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');

const HEX = n => n.toString(16).padStart(2, '0').repeat(32);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const B = 'tpr-' + Date.now().toString(36);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', captureBeyondViewport: false })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        for (const [id, jt] of [['orch', 'Orchestrator'], ['dev', 'Developer']]) assert.equal((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: jt })).status, 200);
        const goal = (await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Lists on shared rows', outcome: 'One row grammar.', done_when: 'All lists use it.' })).body.id;
        const mk = async (title, extra = {}) => (await api('POST', `/api/board/${B}/tasks`, { title, body: 'Text of ' + title, created_by: 'orch', priority: 'medium', goal_id: goal, ...extra })).body.id;
        const main = await mk('Ship the release notes', { assigned_to: 'dev' }), dep = await mk('Tag the release'), f1 = await mk('Fix the typo the review found', { assigned_to: 'dev' }), f2 = await mk('Add the changelog link');
        const FILES = ['notes-draft.md', 'release-shot.png'].map((name, i) => ({ id: HEX(i + 1), name, media_type: i ? 'image/png' : 'text/markdown', size: (i + 1) * 2048, tags: i ? ['for review'] : [], task_id: main, task_title: 'Ship the release notes', goal_id: goal, goal_title: 'Lists on shared rows',
            created_at: new Date(Date.UTC(2026, 11, 1, 10 + i)).toISOString(), uri: 'coral://artifacts/' + HEX(i + 1), available: true, inline: false, reference_count: 1, source: 'task', produced_by: 'dev', board_id: B }));
        await ev(`(() => { const real = window.fetch.bind(window), files = ${JSON.stringify(FILES)};
            const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
            window.fetch = async (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin), m = String((o && o.method) || 'GET').toUpperCase();
                if (m === 'GET' && url.pathname === '/api/board/${B}/artifacts') return json({ project: ${JSON.stringify(B)}, artifacts: files, total: files.length, has_more: false, counts: { matched: files.length, all: files.length } });
                const resp = await real(u, o); if (m !== 'GET') return resp;
                const r = /^\\/api\\/board\\/[^/]+\\/tasks\\/(\\d+)$/.exec(url.pathname);
                if (r && Number(r[1]) === ${main}) { const j = await resp.clone().json();
                    j.blocked_by = [{ task_id: ${dep}, title: 'Tag the release', status: 'pending', satisfied: false, condition: 'success', board_id: ${JSON.stringify(B)} }, { task_id: ${dep}, title: 'Sign the build', status: 'completed', satisfied: true, condition: 'success', board_id: 'tpr-other-team' }]; // another team's task with the same id
                    j.follow_ups = [{ id: ${f1}, title: 'Fix the typo the review found', status: 'pending', assigned_to: 'dev', goal_id: ${goal}, updated_at: j.created_at }, { id: ${f2}, title: 'Add the changelog link', status: 'completed', assigned_to: 'dev', goal_id: ${goal}, updated_at: j.created_at }];
                    j.workflow = { ...(j.workflow || {}), artifacts: [{ name: 'build log', uri: 'https://example.com/build/42.log', revision: 'sha256:${HEX(9)}' }] };
                    j.artifact_count = files.length; return json(j); }
                return resp; }; return true; })()`);
        const TASK = '#team-panel-item';
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'tasks', item: ${main} }); true`);
            await waitFor(`/^#${main} /.test((document.getElementById('team-task-title') || {}).textContent || '') && !!document.querySelector('.team-task-artifacts .ir-row[data-key]') && !!document.querySelector('.team-task-blocked-by .ir-row[data-task-id]') && !!document.querySelector('.team-task-followups .ir-row[data-task-id]')`, at + 'the task page and its three lists', 15000);
            await new Promise(r => setTimeout(r, 300)); // sleep-ok: the lazy sections settle
            const r = await ev(`(() => { const page = document.querySelector('${TASK}') || document.body, a = page.querySelector('.team-task-artifacts'), b = page.querySelector('.team-task-blocked-by'), f = page.querySelector('.team-task-followups');
                const names = s => [...s.querySelectorAll('.ir-row[data-key] .ir-name, .ir-row[data-task-id] .ir-name')].map(n => n.textContent.trim());
                return { files: names(a), fileCols: [...a.querySelectorAll('.ir-head .ir-hcell')].filter(c => c.getClientRects().length).map(c => c.dataset.col), filesTable: !!a.querySelector('table, .artifact-table, .dt-table'),
                    deps: names(b), depText: b.textContent, depOld: !!page.querySelector('.task-dep-item, .task-deps-list'), depKeys: [...b.querySelectorAll('.ir-row[data-task-id]')].map(x => x.dataset.rowKey), sortBars: [...page.querySelectorAll('.team-task-blocked-by .tasks-sort-select, .team-task-followups .tasks-sort-select')].map(x => Math.round(x.getBoundingClientRect().height)),
                    ...Object.fromEntries([...b.querySelectorAll('.ir-row[data-task-id]')].map(x => [/Sign the build/.test(x.textContent) ? 'foreign' : 'local', { disabled: x.querySelector('[data-ir-ctl=select]') ? x.querySelector('[data-ir-ctl=select]').disabled : null, badges: [...x.querySelectorAll('.ir-badge')].map(y => y.textContent).join('|') }])), depBadges: [...b.querySelectorAll('.ir-row[data-task-id] .ir-badge')].map(x => x.textContent), depTime: [...b.querySelectorAll('.ir-row[data-task-id] [data-col=time]')].map(x => x.textContent),
                    fuHead: f.querySelector('h3').textContent, fu: names(f), fuTable: !!f.querySelector('table, .dt-table'), status: [...f.querySelectorAll('.ir-row[data-task-id] .ir-status')].map(s => s.textContent.trim()), fuGoal: f.querySelector('.ir-row[data-task-id]').textContent,
                    evidenceLines: /Completion artifacts/.test(page.textContent), sideways: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
            console.log(at + JSON.stringify(r));
            check(r.files.length === 3 && r.files.some(n => /notes-draft\.md/.test(n)) && r.files.some(n => /build log/.test(n)), `${at}Artifacts lists the two stored files and the result's web address as shared rows: ${JSON.stringify(r.files)}`);
            check(!r.filesTable, `${at}no page-local table is left in Artifacts`);
            check(!r.evidenceLines, `${at}the web address is a row, not a "Completion artifacts" line above the table`);
            check(r.deps.length === 2 && /Tag the release/.test(r.deps[0] + r.deps[1]) && /Sign the build/.test(r.deps[0] + r.deps[1]) && /Unmet/.test(r.depText) && !r.depOld, `${at}Blocked by is two shared task rows with their conditions, the same id on two teams not folded into one: ${JSON.stringify([r.deps, r.depOld])}`);
            check(r.depKeys.length === 2 && r.depKeys[0] !== r.depKeys[1], `${at}the two dependencies with one id have their own keys: ${JSON.stringify(r.depKeys)}`);
            check(r.foreign && /On tpr-other-team/.test(r.foreign.badges) && r.local && (mobile || (r.foreign.disabled === true && r.local.disabled === false)), `${at}another team's dependency is read-only (no check: the bulk actions act on this team), with its team as a badge: ${JSON.stringify([r.local, r.foreign])}`);
            check(r.fuHead === 'Follow-ups (2, 1 open)' && r.fu.length === 2 && !r.fuTable, `${at}Follow-ups are shared task rows: ${JSON.stringify([r.fuHead, r.fu])}`);
            check(!r.sideways, `${at}the page does not scroll sideways`);
            check(mobile ? r.sortBars.length === 2 && r.sortBars.every(h => h >= 44) : r.sortBars.length === 0, `${at}${mobile ? 'each list has the team Tasks tab\'s 44 px Sort select (a phone has no column heads)' : 'the column heads sort (no Sort select)'}: ${JSON.stringify(r.sortBars)}`);
            check(r.depBadges.includes('Unmet') && !r.depTime.some(x => /Unmet/.test(x)), `${at}the unmet condition is a badge beside the title, not words in another column: ${JSON.stringify([r.depBadges, r.depTime])}`);
            check(r.fuGoal.includes('#' + goal) && !/No goal/.test(r.fuGoal), `${at}a follow-up row shows its goal, as on the team Tasks tab: ${JSON.stringify(r.fuGoal)}`);
            // a stored file's row is as tall as on the team's Artifacts tab (the same file, the same shared row), at either width
            const geo = sel => ev(`(() => { const r = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => /notes-draft\\.md/.test((x.querySelector('.ir-name') || {}).textContent || '')); return r ? { h: Math.round(r.getBoundingClientRect().height) } : null; })()`);
            const taskRow = await geo('.team-task-artifacts .ir-row[data-key]');
            await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'artifacts' }); true`);
            await waitFor(`document.querySelectorAll('.ia-table .ir-row[data-key]').length >= 2 && !document.querySelector('.team-task-artifacts')`, at + 'the team Artifacts tab', 15000);
            const teamRow = await geo('.ia-table .ir-row[data-key]');
            check(taskRow && teamRow && Math.abs(taskRow.h - teamRow.h) <= 1, `${at}a file's row is as tall as on the team's Artifacts tab: ${taskRow && taskRow.h} vs ${teamRow && teamRow.h}`);
            await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'tasks', item: ${main} }); true`);
            await waitFor(`!!document.querySelector('.team-task-followups .ir-row[data-task-id]')`, at + 'the task page again', 15000);
            if (!mobile) { // Select all on Blocked by selects this team's dependency only
                const sel = await ev(`(() => { const b = document.querySelector('.team-task-blocked-by'), all = b.querySelector('.ir-head input[type=checkbox]'); if (!all) return 'no select-all'; all.click(); const on = [...b.querySelectorAll('.ir-row.ir-selected')].map(x => x.textContent); all.click(); return on; })()`);
                check(Array.isArray(sel) && sel.length === 1 && /Tag the release/.test(sel[0]), `${at}Select all on Blocked by selects only this team's dependency: ${JSON.stringify(sel)}`);
            }
            if (!mobile) {
                // the same header columns as the team's Artifacts tab
                await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'artifacts' }); true`);
                await waitFor(`document.querySelectorAll('#team-panel-artifacts .ir-row[data-key], .team-artifacts .ir-row[data-key], [id*=artifacts] .ia-table .ir-row[data-key]').length >= 2`, at + 'the team Artifacts tab', 15000);
                const teamCols = await ev(`[...document.querySelectorAll('.ia-table .ir-head .ir-hcell')].filter(c => c.getClientRects().length).map(c => c.dataset.col)`);
                check(JSON.stringify(teamCols) === JSON.stringify(r.fileCols), `${at}the task's Artifacts header shows the team tab's columns (none hidden by a narrower box): ${JSON.stringify([r.fileCols, teamCols])}`);
            }
            for (const theme of ['light', 'dark']) {
                await setTheme(ev, theme);
                for (const [tab, name] of [['tasks', 'tasks'], ['artifacts', 'artifacts']]) { await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: '${tab}' }); true`); await new Promise(r => setTimeout(r, 900)); await shot(`team-${name}-${w}-${theme}`); } // sleep-ok: a screenshot after the tab draws
                await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'tasks', item: ${main} }); true`);
                await waitFor(`!!document.querySelector('.team-task-followups .ir-row[data-task-id]')`, at + 'the task page again', 15000);
                for (const sel of ['.team-task-artifacts', '.team-task-blocked-by']) { await ev(`document.querySelector('${sel}').scrollIntoView({ block: 'start' }); true`); await new Promise(r => setTimeout(r, 300)); await shot(`task-${sel.slice(11)}-${w}-${theme}`); } // sleep-ok: the scroll settles
            }
            // a follow-up opens its own page
            await ev(`document.querySelector('.team-task-followups .ir-row[data-task-id="${f1}"] .ir-name').click(); true`);
            await waitFor(`/^#${f1} /.test((document.getElementById('team-task-title') || {}).textContent || '')`, at + 'the follow-up opens its own page', 8000);
        }
        assert.deepEqual(problems, [], 'Task page lists:\n  ' + problems.join('\n  '));
        console.log('PASS the task page lists Artifacts, Blocked by and Follow-ups on the shared rows, at 1280 and 390');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
