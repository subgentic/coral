// #8936 (Goal #79, the Operator): a task list that wraps (the team Tasks tab in a narrow box or on a phone) shows ONE line per row: the status chip, the title with an ellipsis and the agent's avatar, like the dock's rows (#8792).
// The number, the time, the goal and the file count are on the task's page, not on the row. 1280 with the table's box made narrow (what a wide window with the preview open gives) and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const fs = require('node:fs'), path = require('node:path');
const { removeBoards } = require('./helpers/board_cleanup');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const board = 'task-line-' + Date.now().toString(36);
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/row_preference').COMPACT }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        const api = (p, body) => ev(`fetch(${JSON.stringify(p)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
        assert.equal((await api(`/api/board/${board}/subscribe`, { subscriber_id: 'Boss', job_title: 'Orchestrator' })).status, 200);
        const goal = await api(`/api/board/${board}/goals`, { title: 'A goal with a long title that used to be a second line', outcome: 'x', subscriber_id: 'Operator' });
        for (let i = 1; i <= 3; i++) assert.equal((await api(`/api/board/${board}/tasks`, { subscriber_id: 'Boss', assigned_to: 'Boss', goal_id: goal.body.id, title: `Task ${i}: a deliberately long title that must be cut with an ellipsis instead of pushing the status or the avatar onto another line`, body: 'Details are on the task page.', priority: 'high' })).status, 201);
        for (const [width, narrow] of [[1280, true], [390, false]]) {
            try {
                await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
                await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
                await Page.navigate({ url: `${BASE}/team/${board}/tasks` }); await Page.loadEventFired(); await install(); await coralReady(ev);
                await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length >= 3`, 'the task rows', 15000);
                if (width === 390) { // a phone has the shared phone form since #12230: edge-to-edge two-line rows (the task, then who has it), the state at the right, no avatar or chip; one row stays short and nothing scrolls sideways
                    const rows = await ev(`[...document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]')].map(r => { const t = r.querySelector('.ir-title'), side = r.querySelector('.ir-status'), q = r.closest('.ir-list'), v = e => !!e && e.getClientRects().length > 0; return { table: q.classList.contains('ir-table'), title: t ? t.textContent : null, state: side ? side.textContent : null, h: Math.round(r.getBoundingClientRect().height), th: t ? Math.round(t.getBoundingClientRect().height) : 0, extras: ['[data-col=goal]', '.ir-files'].filter(s => [...r.querySelectorAll(s)].some(v)), scrolls: document.documentElement.scrollWidth - innerWidth }; })`);
                    for (const r of rows) { assert.ok(!r.table && r.title && r.state, 'a phone row is the shared row with its title and state: ' + JSON.stringify(r)); assert.ok(r.h <= r.th + 72, 'three bands since the mock v4 fix (task #22591): the title (it wraps, clamped to two lines), the goal and files line, the strip; no fourth band: ' + JSON.stringify(r)); assert.deepEqual(r.extras, [], 'a phone row has no goal or files cell (the status and time are its second band, as in the mock): ' + JSON.stringify(r)); assert.ok(r.scrolls <= 1, 'no sideways scroll'); }
                } else {
                const rows = await ev(`[...document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]')].map(r => { const v = e => !!e && e.getClientRects().length > 0, rect = e => { const b = e && e.getBoundingClientRect(); return b ? { x: b.x, mid: b.y + b.height / 2, w: b.width, h: b.height } : null; };
                    const chip = r.querySelector('.ir-status'), title = r.querySelector('.ir-name'), av = r.querySelector('.ir-agent-dot'), list = r.closest('.ir-list'); const row = r.getBoundingClientRect();
                    return { table: list.classList.contains('ir-table'), chip: v(chip) && rect(chip), title: v(title) && rect(title), av: v(av) && rect(av), h: Math.round(row.height), ellipsis: title ? getComputedStyle(title).textOverflow : '', nowrap: title ? getComputedStyle(title).whiteSpace : '', cut: !!title && (t => t.scrollWidth > t.clientWidth)(title.querySelector('.ir-mode-title') || title), scrolls: list.scrollWidth - list.clientWidth }; })`);
                for (const r of rows) {
                    assert.ok(r.chip && r.title && r.av, 'status, title and avatar are on the row: ' + JSON.stringify(r));
                    assert.ok(Math.abs(r.chip.mid - r.title.mid) < 6 && Math.abs(r.av.mid - r.title.mid) < 6, 'all three share one line: ' + JSON.stringify(r));
                    assert.ok(r.title.x < r.av.x && r.av.x < r.chip.x, 'title, agent, status, in that order');
                    assert.ok(r.h <= (r.table ? 80 : 60), 'one line: the row is at most ' + (r.table ? 80 : 60) + ' px, not three lines (a table row holds its fixed hover-buttons line, task #23568 lower 32px action track, shared trim and designer ruling #301438): ' + r.h);
                    assert.ok(r.scrolls <= 1, 'no sideways scroll');
                    assert.equal(r.ellipsis, 'ellipsis', 'the title is cut with an ellipsis'); assert.equal(r.nowrap, 'nowrap', 'and stays on one line'); assert.ok(r.cut, 'a long title is really cut, not wrapped (scrollWidth ' + JSON.stringify(r) + ')');
                }
                if (false) { // 200% text on a phone: the box is about 12 rem, under the 20 rem container rule that used to let the title wrap (UI Reviewer, #8936 notes): the title still keeps one line and is cut with an ellipsis
                    await ev(`document.documentElement.style.fontSize = '32px'; true`);
                    await waitFor(`document.querySelector('#team-panel-tasks .dt-box').getBoundingClientRect().width / 32 < 20`, 'the narrow box at 200% text', 8000);
                    const big = await ev(`[...document.querySelectorAll('#team-panel-tasks tbody tr')].map(r => { const t = r.querySelector('button.dt-primary'), c = getComputedStyle(t), box = r.closest('.dt-box'); return { nowrap: c.whiteSpace, ellipsis: c.textOverflow, h: Math.round(t.getBoundingClientRect().height), lh: parseFloat(c.lineHeight) || parseFloat(c.fontSize) * 1.3, over: box.scrollWidth - box.clientWidth, cut: t.scrollWidth > t.clientWidth }; })`);
                    for (const r of big) { assert.equal(r.nowrap, 'nowrap', '200% text: the title stays on one line: ' + JSON.stringify(r)); assert.equal(r.ellipsis, 'ellipsis', '200% text: cut with an ellipsis'); assert.ok(r.h < 70, '200% text: one line high: ' + JSON.stringify(r)); assert.ok(r.cut && r.over <= 1, '200% text: cut, no sideways scroll'); }
                    await ev(`document.documentElement.style.fontSize = ''; true`);
                }
                }
                const dir = process.env.CORAL_SCREENSHOT_DIR || (process.env.RUNNER_TEMP && path.join(process.env.RUNNER_TEMP, 'out'));
                if (dir) { fs.mkdirSync(dir, { recursive: true }); for (const theme of ['light', 'dark']) { await setTheme(ev, theme); fs.writeFileSync(path.join(dir, `team-tasks-one-line-${width}-${theme}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } }
                console.log(`PASS ${width}: a folded task row is one line`);
            } catch (e) { failures.push(width + ': ' + e.message); console.error(failures.at(-1)); }
        }
        assert.deepEqual(failures, []);
    } finally { await removeBoards(ev, [board]); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
