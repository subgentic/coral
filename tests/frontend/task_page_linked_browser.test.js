// Task #23861 (Operator 2026-12-02 on task #23711: "there were lots of weird groupings. it needs to be reworked"; mock task-page-flat-rows-23861.html approved 22:14Z): a task's page lists
// everything linked to it in ONE flat list of shared rows, newest first: what it is blocked by, its follow-ups, the work handed to it, its stored files, the files sent with its review, the web
// addresses and text results on its result. A Kind column says what each row is; Group by sits in the list's toolbar and starts at None (its one choice is Kind). No separate Blocked by,
// Follow-ups, Artifacts, Input, review file or Completion artifacts lists are left. 1280 and 390; the board and tasks are real, the task's links and its file list are stubbed on the page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');

const HEX = n => n.toString(16).padStart(2, '0').repeat(32);
const KINDS = ['Blocked by', 'Blocked by', 'Follow-up', 'Follow-up', 'Input', 'File', 'File', 'File', 'Link', 'Result'];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const B = 'tpl-' + Date.now().toString(36);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', captureBeyondViewport: false })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/row_preference').COMPACT }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        for (const [id, jt] of [['orch', 'Orchestrator'], ['dev', 'Developer'], ['designer', 'Designer']]) assert.equal((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: jt })).status, 200);
        const goal = (await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Release 2.4', outcome: 'Notes out.', done_when: 'Posted.' })).body.id;
        const mk = async (title, extra = {}) => (await api('POST', `/api/board/${B}/tasks`, { title, body: 'Text of ' + title, created_by: 'orch', priority: 'medium', goal_id: goal, ...extra })).body.id;
        const main = await mk('Ship the release notes', { assigned_to: 'dev' }), dep = await mk('Tag the release'), f1 = await mk('Fix the typo the review found', { assigned_to: 'dev' }), f2 = await mk('Add the changelog link'), inp = await mk('Draft notes', { assigned_to: 'designer' });
        const at = h => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
        const FILES = ['notes-draft.md', 'release-shot.png'].map((name, i) => ({ id: HEX(i + 1), name, media_type: i ? 'image/png' : 'text/markdown', size: (i + 1) * 2048, tags: i ? ['for review'] : [], task_id: main, task_title: 'Ship the release notes', goal_id: goal, goal_title: 'Release 2.4',
            created_at: at(2 + i), uri: 'coral://artifacts/' + HEX(i + 1), available: true, inline: false, reference_count: 1, source: 'task', produced_by: 'dev', board_id: B }));
        await ev(`(() => { const real = window.fetch.bind(window), files = ${JSON.stringify(FILES)};
            const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
            window.fetch = async (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin), m = String((o && o.method) || 'GET').toUpperCase();
                if (m === 'GET' && url.pathname === '/api/board/${B}/artifacts') return json({ project: ${JSON.stringify(B)}, artifacts: files, total: files.length, has_more: false, counts: { matched: files.length, all: files.length } });
                const resp = await real(u, o); if (m !== 'GET') return resp;
                const r = /^\\/api\\/board\\/[^/]+\\/tasks\\/(\\d+)$/.exec(url.pathname);
                if (r && Number(r[1]) === ${main}) { const j = await resp.clone().json();
                    j.blocked_by = [{ task_id: ${dep}, title: 'Tag the release', status: 'pending', satisfied: false, condition: 'success', board_id: ${JSON.stringify(B)}, updated_at: ${JSON.stringify(at(5))} }, { task_id: ${dep}, title: 'Sign the build', status: 'completed', satisfied: true, condition: 'success', board_id: 'tpl-other-team' }]; // another team's task with the same id
                    j.follow_ups = [{ id: ${f1}, title: 'Fix the typo the review found', status: 'pending', assigned_to: 'dev', goal_id: ${goal}, updated_at: ${JSON.stringify(at(9))} }, { id: ${f2}, title: 'Add the changelog link', status: 'completed', assigned_to: 'dev', goal_id: ${goal}, updated_at: ${JSON.stringify(at(8))} }];
                    j.workflow = { ...(j.workflow || {}), inputs: [{ task_id: ${inp}, board_id: ${JSON.stringify(B)}, outcome: 'success', artifacts: [] }],
                        artifacts: [{ name: 'build log', uri: 'https://example.com/build/42.log' }, { name: 'word count', content: '812 words' }],
                        completion_review: { submitted_by: 'dev', submitted_at: ${JSON.stringify(at(6))}, proposed_outcome: 'success', artifacts: [{ name: 'diff-summary.txt', uri: 'coral://artifacts/${HEX(3)}' }] } };
                    j.updated_at = ${JSON.stringify(at(7))}; j.artifact_count = files.length; return json(j); }
                return resp; }; return true; })()`);
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'tasks', item: ${main} }); true`);
            await waitFor(`/^#${main} /.test((document.getElementById('team-task-title') || {}).textContent || '') && document.querySelectorAll('.team-task-linked .ir-row[data-linked-kind]').length === ${KINDS.length} && !!document.querySelector('.team-task-extra')
                && /Draft notes/.test((document.querySelector('.team-task-linked .ir-row[data-linked-kind="Input"]') || {}).textContent || '')`, at + 'the task page and its Linked list, with the Input row read from its task (task #24192: drawn as Task N first, filled once the task is read)', 15000);
            const read = () => ev(`(() => { const page = document.getElementById('team-panel-item') || document.body, l = page.querySelector('.team-task-linked'), rows = [...l.querySelectorAll('.ir-row[data-linked-kind]')];
                return { lists: page.querySelectorAll('.team-task-linked').length, head: (l.querySelector('h3') || {}).textContent, kinds: rows.map(r => r.dataset.linkedKind).sort(), names: rows.map(r => r.querySelector('.ir-name').textContent.trim()),
                    ats: rows.map(r => r.dataset.at || ''), old: [...page.querySelectorAll('.team-task-blocked-by, .team-task-followups, .team-task-artifacts, .task-dep-item')].length,
                    oldWords: ['Completion artifacts', 'Input from', 'Blocked By', 'Follow-ups ('].filter(s => page.textContent.includes(s)), reviewFile: !!page.querySelector('.team-task-extra') && page.querySelector('.team-task-extra').textContent.includes('diff-summary'),
                    unmet: rows.filter(r => [...r.querySelectorAll('.ir-badge')].some(b => b.textContent === 'Unmet')).map(r => r.querySelector('.ir-name').textContent.trim()),
                    foreign: (() => { const r = rows.find(x => /Sign the build/.test(x.textContent)); const c = r && r.querySelector('[data-ir-ctl=select]'); return r ? { badges: [...r.querySelectorAll('.ir-badge')].map(b => b.textContent), disabled: c ? c.disabled : null } : null; })(),
                    cols: [...l.querySelectorAll('.ir-head .ir-hcell')].filter(c => c.getClientRects().length).map(c => c.dataset.col), heads: l.querySelectorAll('.ir-head').length,
                    group: [...l.querySelectorAll('button')].map(b => b.textContent.trim()).find(t => /^Group/.test(t)) || '', heights: rows.map(r => Math.round(r.getBoundingClientRect().height)),
                    icons: rows.flatMap(r => [...r.querySelectorAll('.ir-kind')]).filter(i => i.getClientRects().length).length,
                    avatars: rows.filter(r => { const c = r.querySelector('[data-col=agent]'); return c && !!c.querySelector('*'); }).length,
                    inputAgent: (() => { const r = rows.find(x => x.dataset.linkedKind === 'Input'); return r ? (${mobile} ? r.textContent : (r.querySelector('[data-col=agent]') || {}).textContent || '') : null; })(),
                    sideways: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
            const r = await read();
            console.log(at + JSON.stringify(r));
            check(r.lists === 1 && r.head === `Linked (${KINDS.length})`, `${at}one Linked list with its count: ${JSON.stringify([r.lists, r.head])}`);
            check(JSON.stringify(r.kinds) === JSON.stringify([...KINDS].sort()), `${at}every link is one row with its kind: ${JSON.stringify(r.kinds)}`);
            check(r.old === 0 && r.oldWords.length === 0 && !r.reviewFile, `${at}no separate Blocked by, Follow-ups, Artifacts, Input, review file or Completion artifacts list is left: ${JSON.stringify([r.old, r.oldWords, r.reviewFile])}`);
            const dated = r.ats.filter(Boolean);
            const firstEmpty = r.ats.indexOf('');
            check(dated.length >= 8 && dated.every((x, i) => !i || dated[i - 1] >= x) && (firstEmpty === -1 || r.ats.slice(firstEmpty).every(x => !x)), `${at}newest first, the rows with no time last: ${JSON.stringify(r.ats)}`);
            check(r.names[0].includes('Draft notes') && r.names[1].includes('Fix the typo the review found'), `${at}the newest row is first (the input, read from its task, was made by this test): ${JSON.stringify(r.names.slice(0, 2))}`);
            check(r.unmet.length === 1 && /Tag the release/.test(r.unmet[0]), `${at}the unmet dependency keeps its Unmet badge: ${JSON.stringify(r.unmet)}`);
            check(r.foreign && r.foreign.badges.includes('On tpl-other-team') && (mobile || r.foreign.disabled === true), `${at}another team's task is read-only, with its team as a badge: ${JSON.stringify(r.foreign)}`);
            check(r.group === (mobile ? 'Group: None' : 'Group by: None'), `${at}Group by is in the list's toolbar and starts at None: ${JSON.stringify(r.group)}`);
            check(mobile ? r.heads === 0 : r.heads === 1 && JSON.stringify(r.cols) === JSON.stringify(['sel', 'name', 'kind', 'agent', 'status', 'updated']), `${at}${mobile ? 'a phone has no column row' : 'one column row: Name, Kind, Agent, Status, Updated'}: ${JSON.stringify([r.heads, r.cols])}`);
            check(mobile || r.heights.every(x => x <= 48), `${at}a row is one line tall: ${JSON.stringify(r.heights)}`);
            check(!r.sideways, `${at}the page does not scroll sideways`);
            check(r.icons === 0, `${at}a row starts at its box and its name, no kind or state icon (the mock): ${r.icons} icons drawn`);
            check(mobile || r.avatars === 0, `${at}the Agent cell is the name as plain text, no avatar (the mock): ${r.avatars} cells with an avatar`);
            check(/designer/.test(r.inputAgent || ''), `${at}the Input row names the agent of the task the input came from: ${JSON.stringify(r.inputAgent)}`);
            await ev(`document.querySelector('.team-task-linked').scrollIntoView({ block: 'start' }); true`); await new Promise(r => setTimeout(r, 200)); // sleep-ok: the scroll settles before a screenshot
            await shot(`task-linked-${w}`);
            // Group by Kind puts the rows under one head per kind, and None takes them back to one flat list
            await ev(`[...document.querySelectorAll('.team-task-linked button')].find(b => /^Group/.test(b.textContent.trim())).click(); true`);
            await waitFor(`document.querySelectorAll('.team-task-linked .ir-row[data-linked-group]').length === 6`, at + 'Group by Kind: six kind heads', 5000);
            const g = await ev(`({ heads: [...document.querySelectorAll('.team-task-linked .ir-row[data-linked-group]')].map(r => r.querySelector('.ir-name').textContent.trim()), btn: [...document.querySelectorAll('.team-task-linked button')].map(b => b.textContent.trim()).find(t => /^Group/.test(t)) })`);
            check(/Kind$/.test(g.btn) && g.heads.some(x => /^Follow-up/.test(x)), `${at}Group by Kind heads: ${JSON.stringify(g)}`);
            await shot(`task-linked-grouped-${w}`);
            await ev(`[...document.querySelectorAll('.team-task-linked button')].find(b => /^Group/.test(b.textContent.trim())).click(); true`);
            await waitFor(`!document.querySelector('.team-task-linked .ir-row[data-linked-group]') && document.querySelectorAll('.team-task-linked .ir-row[data-linked-kind]').length === ${KINDS.length}`, at + 'Group by None again', 5000);
            // a text result opens its text
            await ev(`[...document.querySelectorAll('.team-task-linked .ir-row[data-linked-kind=Result] .ir-name')][0].click(); true`);
            await waitFor(`[...document.querySelectorAll('dialog[open], .linked-result-text')].some(d => /812 words/.test(d.textContent))`, at + 'the Result row opens its text', 5000);
            await ev(`(() => { const d = document.querySelector('dialog[open]'); if (d) d.close(); return true; })()`);
            // a follow-up opens its own page
            await ev(`document.querySelector('.team-task-linked .ir-row[data-task-id="${f1}"] .ir-name').click(); true`);
            await waitFor(`/^#${f1} /.test((document.getElementById('team-task-title') || {}).textContent || '')`, at + 'the follow-up opens its own page', 8000);
        }
        assert.deepEqual(problems, [], 'Task page Linked list:\n  ' + problems.join('\n  '));
        console.log('PASS the task page lists its links in one flat Linked list, newest first, with Group by None, at 1280 and 390');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
