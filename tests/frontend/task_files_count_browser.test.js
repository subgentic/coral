// A task row says how many artifacts its results reference (#8575, goal #61): a quiet "3 files" button on the row's meta line (the page icon and the count, 12/400, named "3 artifacts, open"),
// nothing for a task with none; pressed, it opens the task and brings its Linked list to the top, its first file focused (task #23861). The count is the server's artifact_count on the list item, read from real completions (no stubs), and it equals the
// rows the task page's section draws for the same task, a file two tasks reference (the team's list holds it once, under the newest task: #8591) included. Real board on the isolated dev server (removed again); the team Tasks tab at 1280, folded at 390 px: the button is a 44 px target there without a taller row.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const SHARED = 'coral://artifacts/' + 'c'.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'files-' + Date.now().toString(36);
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        for (const [sid, jt] of [['orch', 'Orchestrator'], ['be', 'Backend Dev']]) assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: sid, job_title: jt })).status < 300);
        const ids = [];
        for (const title of ['Write the report', 'A task with nothing attached', 'Draw the diagram']) { const m = await api('POST', `/api/board/${B}/tasks`, { title, body: 'x', assigned_to: 'be', created_by: 'orch', priority: 'high' }); assert.ok(m.status < 300, JSON.stringify(m)); ids.push(m.body.id); }
        // the report references three files, one of them also the diagram's: the team's list (and so the count) has it under the newest task, the diagram
        const done = async (id, artifacts) => { assert.ok((await api('POST', `/api/board/${B}/tasks/claim`, { subscriber_id: 'be', task_id: id })).status < 300); const r = await api('POST', `/api/board/${B}/tasks/${id}/complete`, { subscriber_id: 'be', message: 'done', outcome: 'success', artifacts }); assert.ok(r.status < 300, JSON.stringify(r)); };
        await done(ids[0], [{ name: 'report.md', content: '# report' }, { name: 'notes.txt', content: 'notes' }, { name: 'shared.md', uri: SHARED }]);
        await done(ids[2], [{ name: 'shared.md', uri: SHARED }]);

        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `at ${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'tasks' }); true`);
            await waitFor(`!!document.querySelector('#team-panel-tasks .filter-menu [data-filter="all"]')`, 'the All filter', 15000);
            await ev(`document.querySelector('#team-panel-tasks .filter-menu [data-filter="all"]').click(); true`); // the two completed tasks are in All
            await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length === 3`, 'the three tasks', 15000);

            console.log(`${at}the count on the rows that have artifacts`);
            const rows = await ev(`[...document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]')].map(r => { const b = r.querySelector('button.ir-files'); return { title: r.querySelector('.ir-name').textContent.replace(/^#\\d+/, '').replace(/ task #\\d+$/, ''), files: b ? { text: b.textContent.trim(), name: b.getAttribute('aria-label'), icon: b.querySelector('svg.ir-clip').getAttribute('aria-hidden') } : null, context: (r.querySelector('.ir-context') || {}).textContent || '' }; })`);
            if (mobile) { // a phone's task row is the shared phone form (#12230): two lines, the state at the right, no file count on the row (it is on the task's page)
                const shown = await ev(`[...document.querySelectorAll('#team-panel-tasks button.ir-files')].some(b => b.getClientRects().length > 0)`);
                assert.equal(shown, false, at + 'a phone row does not draw the file button');
                assert.ok(/2 files/.test(rows.find(r => r.title.includes('Write the report')).context) && /1 file(?!s)/.test(rows.find(r => r.title.includes('Draw the diagram')).context), at + 'the line under a phone title says the goal and "N files" (mock v4): ' + JSON.stringify(rows.map(r => r.context)));
                await shot(`task-files-${w}`);
                continue;
            }
            const by = Object.fromEntries(rows.map(r => [r.title, r.files]));
            assert.deepEqual(by['Write the report'], { text: '2', name: '2 artifacts, open', icon: 'true' }, at + JSON.stringify(rows));
            assert.deepEqual(by['Draw the diagram'], { text: '1', name: '1 artifact, open', icon: 'true' });
            assert.equal(by['A task with nothing attached'], null, at + 'no count for a task with none');
            if (mobile) { // #8936: a phone's task row is one line (status, title, avatar); the file count is on the task's page, so the button is not drawn in the row (it stays in the page for a screen reader of the wide layout only)
                const shown = await ev(`[...document.querySelectorAll('#team-panel-tasks button.ir-files')].some(b => b.getClientRects().length > 0)`);
                assert.equal(shown, false, at + 'a folded phone row does not draw the file count');
                await shot(`task-files-${w}`);
                continue;
            }
            const g = await ev(`(() => { const b = document.querySelector('#team-panel-tasks button.ir-files'), cs = getComputedStyle(b), r = b.getBoundingClientRect(), tr = b.closest('.ir-row').getBoundingClientRect(), pe = getComputedStyle(b, '::after'); return { size: cs.fontSize, weight: cs.fontWeight, h: Math.round(tr.height), hit: [parseFloat(pe.width), parseFloat(pe.height)], inRow: r.right <= tr.right + 1 && r.left >= tr.left - 1, wide: document.documentElement.scrollWidth <= innerWidth }; })()`);
            assert.equal(g.weight, '400'); assert.ok(g.inRow && g.wide, at + JSON.stringify(g));
            if (mobile) { assert.ok(g.hit[0] >= 44 && g.hit[1] >= 44, at + 'its 44 px target: ' + JSON.stringify(g)); assert.ok(g.h <= 80, at + 'a folded row stays compact: ' + g.h); }
            await shot(`task-files-${w}`);

            console.log(`${at}pressed: the task opens at its Linked list, its first file focused`);
            await ev(`document.querySelector('#team-panel-tasks button.ir-files[data-task-files="${ids[0]}"]').click(); true`);
            await waitFor(`!!document.querySelector('#team-panel-item #team-task-title')`, 'the task page', 15000);
            await waitFor(`!!document.getElementById('team-task-linked-head-${ids[0]}')`, 'the Linked list: ' + (await ev(`document.querySelector('#team-panel-item') ? document.querySelector('#team-panel-item').innerText.slice(0, 400) : 'no panel'`)), 15000);
            await waitFor(`!!document.querySelector('#team-panel-item #team-task-title') && !!document.getElementById('team-task-linked-head-${ids[0]}')`, 'the task page and its Linked list', 15000);
            await waitFor(`document.activeElement && document.activeElement.matches('.team-task-linked .ir-row[data-linked-kind=File]')`, 'the focus on the first file of the Linked list (task #23861), not a ring round the heading', 8000);
            assert.equal(await ev(`document.activeElement === document.querySelector('.team-task-linked .ir-row[data-linked-kind=File]')`), true, at + 'the first file row');
            assert.equal(await ev(`document.querySelectorAll('.team-task-linked .ir-row[data-linked-kind=File]').length`), 2, at + 'the count and the section agree: the section lists as many files as the row counted (the shared one is under the newest task)');
            assert.equal(await ev(`document.getElementById('team-task-linked-head-${ids[0]}').hasAttribute('tabindex')`), false, at + 'the heading is not a focus stop');
            assert.match(await ev(`document.getElementById('team-task-title').textContent`), /Write the report$/);
            await shot(`task-files-open-${w}`);
        }
        console.log('PASS task files count: the count on the rows that have artifacts, opening the task at its Linked list');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
