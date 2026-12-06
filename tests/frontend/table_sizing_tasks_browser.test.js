// The team Tasks table's default column sizes (the long task's row is measured, found by its title: the list is newest first by Updated, and the tasks made a second apart put a short one first, the v2.1.30 gate's flake, task #24799) (#9856, the column sizing design note, rules 3 to 5): the Task column and the Goal share what is left 2 to 1, the Task column is at least 24 characters and the Goal at least 16 (or the Goal has gone), nothing scrolls sideways, and
// the short columns (State, Who, Updated) keep their own widths. Before: the Goal was a fixed 256 px and the Task was cut to 129 px (11 characters) at 1024. Real board over the API, long titles; 1280, 1024 and 800 px. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'tsz-' + Date.now().toString(36);
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/row_preference').COMPACT + `localStorage.removeItem('coral-tasks-group');` }); // Compact rows, and the ungrouped list: another suite of the shard may have left Group by goal in this browser's storage
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        for (const [id, jt] of [['orch', 'Orchestrator'], ['dev', 'Developer']]) assert.equal((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: jt })).status, 200);
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Distributed teams: one team agents across several Corals via the Hub', outcome: 'x', done_when: 'y' }); assert.equal(g.status, 201);
        for (const t of ['Build the column sizing for every list so no name is cut while a column sits empty', 'Review the patch', 'Fourth task']) assert.ok((await api('POST', `/api/board/${B}/tasks`, { title: t, body: 'x', created_by: 'orch', priority: 'low', goal_id: g.body.id, assigned_to: 'dev' })).status < 300);
        for (const w of [1280, 1024, 800]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'tasks' }); true`);
            await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length >= 3`, `${w}: the tasks`, 15000);
            await new Promise(r => setTimeout(r, 500)); // sleep-ok: the table settles after its first draw
            const m = await ev(`(() => { const box = document.querySelector('#team-panel-tasks .ir-list'), th = k => box.querySelector('.ir-head [data-col="' + k + '"]'), shown = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0,
                td = [...box.querySelectorAll('.ir-row[data-task-id]')].find(r => r.querySelector('.ir-name')?.textContent.startsWith('Build the column sizing')).querySelector('.ir-name'), probe = document.createElement('span'); probe.style.cssText = 'position:absolute;visibility:hidden;width:24ch;font:' + getComputedStyle(td).font; td.append(probe); const ch24 = probe.getBoundingClientRect().width; probe.style.width = '16ch'; const ch16 = probe.getBoundingClientRect().width; probe.remove();
                const row = [...box.querySelectorAll('.ir-row[data-task-id]')].find(r => r.querySelector('.ir-name')?.textContent.startsWith('Build the column sizing')), goalLink = row.querySelector('.ir-link.ir-numbered'), w = k => k === 'name' ? Math.round(row.querySelector('.ir-name').getBoundingClientRect().width) : (shown(goalLink) ? Math.round(goalLink.getBoundingClientRect().width) : 0), goalWhole = !goalLink || goalLink.scrollWidth <= goalLink.clientWidth + 1, rw = c => Math.round(row.querySelector(c).getBoundingClientRect().width);
                return { goalWhole, scroll: box.scrollWidth > box.clientWidth + 1, ch24: Math.round(ch24), ch16: Math.round(ch16), task: w('name'), goal: w('goal'), state: rw('.ir-status'), who: Math.max(0, ...[...box.querySelectorAll('.ir-row[data-task-id] [data-ir-ctl=agent]')].map(e => Math.round(e.getBoundingClientRect().width))), updated: rw('.ir-time') }; })()`);
            assert.equal(m.scroll, false, `${w}: the table does not scroll sideways: ` + JSON.stringify(m));
            assert.ok(m.task >= m.ch24 - 1, `${w}: the Task column is at least 24 characters (${m.ch24} px), it was cut to 129 px at 1024: ` + JSON.stringify(m));
            // the Goal is its number (#N), drawn whole at 1024 and up; the Task keeps its 24 characters beside it
            assert.ok(m.goalWhole, `${w}: the Goal number is not cut: ` + JSON.stringify(m));
            // the Goal goes when the Task and the Goal would not both fit: a dropped Goal leaves all the room to the Task, so Task < 24 ch + 16 ch says there was none
            if (w >= 1024) assert.ok(m.goal > 0 || m.task < m.ch24 + m.ch16, `${w}: the Goal is still drawn at ${w}, unless there is no room for a 24-character Task and a 16-character Goal: ` + JSON.stringify(m));
            assert.ok(m.state <= 130 && m.who <= 140 && m.updated <= 130, `${w}: the short columns stay short (who is the avatar and name, cut with an ellipsis; the track itself is flexible): ` + JSON.stringify(m));
            { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/tasks-sizing-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } }
            console.log(`   ${w}: ok ${JSON.stringify(m)}`);
        }
        console.log('PASS the team Tasks columns fit their content and share the rest');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
