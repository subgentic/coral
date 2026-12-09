// Who made each task, on the Tasks tab of a shared Coral (task #25367, slice c1 of the approved mock "who-sent-what" v2, part 3): each task row has the mark of the person who acted last in the owner's slot, its second line says
// who created it (and what the last one did: "approved by ..."), and the "Person" filter shows only the tasks a person made or last touched. A task an agent made keeps the agent's round mark. The people are made the way
// people_byline_browser makes them (stamped records in the isolated server's database, paused links that dial nothing). Everything it adds is removed at the end. With CORAL_SCREENSHOT_DIR set it saves the tab at 1280 and 390.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const path = require('node:path');
const { sqliteExec } = require('./helpers/sqlite');
const { removeBoards } = require('./helpers/board_cleanup');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');

const DATA = process.env.CORAL_TEST_DATA_DIR || '';
const B = 'people-25367-' + (Date.now() % 100000);
const LINKS = [['lnk-25367a01', 'https://maya-hub.example.invalid', 'maya-hub'], ['lnk-25367a02', 'https://team-hub.example.invalid', 'team-hub']];
const MAYA = ['lnk-25367a01', 'hub-user-0000b001'], JONAS = ['lnk-25367a02', 'hub-user-0000b002'];
// The tasks: title, who made it, and later acts as [kind, detail, who] (who: MAYA, JONAS, 'local' or null for an agent).
const TASKS = [
    ['Export times out over 500 lines', MAYA, []],
    ['Wider table on the invoices page', 'local', [['task_verdict', 'approve', JONAS]]],
    ['Login page blank in Safari', JONAS, [['task_verdict', 'reject', MAYA]]],
    ['Tidy the release notes', null, []],
];

(async () => {
    assert.ok(DATA, 'CORAL_TEST_DATA_DIR names the isolated server\'s data folder (run_cdp_suites.mjs sets it)');
    const SESSIONS = path.join(DATA, 'sessions.db'), BOARD = path.join(DATA, 'messageboard.db');
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500)); return r.result.value; };
    const { waitFor, coralReady, settle } = require('./helpers/wait').bind(ev);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }${body ? `, body: ${JSON.stringify(JSON.stringify(body))}` : ''} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const q = s => s.replace(/'/g, "''");
    let launchAcked = false;
    const cleanUp = async () => {
        sqliteExec(SESSIONS, `DELETE FROM cloud_link WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')});`);
        sqliteExec(BOARD, `DELETE FROM hub_people WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')}, 'local');`);
        sqliteExec(BOARD, `DELETE FROM record_actors WHERE board_id = '${B}';`);
        if (launchAcked) await restoreLaunchNotice(ev).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {});
    };
    const actor = (id, kind, detail, who, at) => {
        const [link, user] = Array.isArray(who) ? who : [null, null];
        sqliteExec(BOARD, `INSERT INTO record_actors (board_id, kind, ref, detail, at, via_link, via_hub_user, local) VALUES ('${B}', '${kind}', '${id}', '${detail}', '${at}', ${link ? `'${link}'` : 'NULL'}, ${user ? `'${user}'` : 'NULL'}, ${who === 'local' ? 1 : 0});`);
    };
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        launchAcked = await quietLaunchNotice(Page, ev, BASE + '/');
        if (launchAcked) await coralReady();

        console.log('1. A team with four tasks made by two Hub people, the person at this computer and an agent');
        for (const [l, origin, label] of LINKS) sqliteExec(SESSIONS, `INSERT OR REPLACE INTO cloud_link (link_id, hub_origin, server_id, label, token, state, max_mode, created_at, source) VALUES ('${l}', '${origin}', 'srv-25367', '${q(label)}', '', 'paused', 'full', '2026-12-09T08:00:00Z', 'test');`);
        for (const [who, name] of [[MAYA, 'Maya Chen'], [JONAS, 'Jonas Weber']]) sqliteExec(BOARD, `INSERT OR REPLACE INTO hub_people (link_id, hub_user, name, updated_at, set_by) VALUES ('${who[0]}', '${who[1]}', '${q(name)}', '2026-12-09T08:55:00Z', 'self');`);
        assert.equal((await api('PUT', '/api/people/local/name', { name: 'Alex Kim' })).status, 200);
        for (const [id, s] of [['orch', 'Orchestrator']]) assert.equal((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: s })).status, 200);
        const ids = [];
        let n = 0;
        for (const [title, by, acts] of TASKS) {
            const r = await api('POST', `/api/board/${B}/tasks`, { title, body: 'x', created_by: by === null ? 'orch' : 'Operator', priority: 'medium' });
            assert.ok(r.status < 300, JSON.stringify(r));
            const id = r.body.id || r.body.task.id; ids.push(id);
            sqliteExec(BOARD, `DELETE FROM record_actors WHERE board_id = '${B}' AND ref = '${id}';`); // the route's own record is replaced by the stamped ones below
            if (by) actor(id, 'task_create', '', by, `2026-12-09T09:0${n++}:00Z`);
            for (const [kind, detail, who] of acts) actor(id, kind, detail, who, `2026-12-09T09:0${n++}:00Z`);
        }
        console.log('   \u2713');

        const open = async (w, h, mobile) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
            const loaded = Page.loadEventFired(); await Page.navigate({ url: `${BASE}/team/${B}/tasks` }); await loaded; await coralReady();
            await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length === 4`, 'the four tasks', { timeout: 15000 });
            await waitFor(`document.querySelectorAll('#team-panel-tasks .row-person').length === 3`, 'three rows with a person\'s mark', { timeout: 15000 });
            await settle(300);
        };
        const rows = () => ev(`[...document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]')].map(r => ({ id: r.dataset.taskId, title: r.querySelector('.ir-name')?.textContent.trim(), mark: r.querySelector('.row-person')?.textContent || '', round: !!r.querySelector('.ir-agent-dot'), line: [...r.querySelectorAll('.ir-sub, .ir-context, .ir-ctx')].map(x => x.textContent).join(' | '), text: r.textContent.replace(/\\s+/g, ' ') }))`);

        const check = async (label, w, h, mobile) => {
            await open(w, h, mobile);
            const r = await rows(), by = id => r.find(x => x.id === String(ids[id]));
            const mark = id => by(id).mark, line = id => by(id).line;
            assert.equal(mark(0), 'MC', `${label}: Maya made task 1 and nobody touched it since: her mark`);
            assert.match(line(0), /created by Maya Chen/);
            assert.doesNotMatch(line(0), / by .* by /, `${label}: one act, one phrase`);
            assert.equal(mark(1), 'JW', `${label}: the last to act on task 2 is Jonas (he approved it)`);
            assert.match(line(1), /created by Alex Kim/); assert.match(line(1), /approved by Jonas Weber/);
            assert.equal(mark(2), 'MC', `${label}: Maya rejected task 3, made by Jonas`);
            assert.match(line(2), /created by Jonas Weber/); assert.match(line(2), /rejected by Maya Chen/);
            assert.equal(await ev(`getComputedStyle(document.querySelector('#team-panel-tasks .row-did')).fontWeight`), '600', `${label}: what they did is bold, as in the mock`);
            assert.equal(mark(3), '', `${label}: an agent's task has no person's mark`);
            assert.doesNotMatch(line(3), /created by/, `${label}: and no created-by line`);
            assert.equal(await ev(`getComputedStyle(document.querySelector('#team-panel-tasks .row-made')).color === getComputedStyle(document.querySelector('#team-panel-tasks .ir-context')).color`), false, `${label}: "created by" is the grey one`);
            // the Person filter
            const label0 = await ev(`document.querySelector('#team-panel-tasks .tasks-person-select .filter-menu-btn').textContent.replace(/\\s+/g, ' ').trim()`);
            assert.match(label0, /^Person: Everyone/);
            await ev(`document.querySelector('#team-panel-tasks .tasks-person-select .filter-menu-btn').click(); true`);
            await waitFor(`document.querySelectorAll('#team-panel-tasks .tasks-person-select [role=menuitemcheckbox][data-filter]').length >= 4`, 'the people in the menu');
            const items = await ev(`[...document.querySelectorAll('#team-panel-tasks .tasks-person-select [role=menuitemcheckbox][data-filter]')].map(b => b.textContent.replace(/\\s+/g, ' ').trim())`);
            assert.deepEqual(items.map(s => s.replace(/\d+$/, '').trim()), ['Everyone', 'Maya Chen', 'Alex Kim', 'Jonas Weber'], `${label}: everyone, then each person behind a task, in the order they appear: ${JSON.stringify(items)}`);
            await ev(`[...document.querySelectorAll('#team-panel-tasks .tasks-person-select [role=menuitemcheckbox][data-filter]')].find(b => /Jonas Weber/.test(b.textContent)).click(); true`);
            await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length === 2`, 'two tasks are behind Jonas');
            assert.deepEqual((await rows()).map(x => x.id).sort(), [String(ids[1]), String(ids[2])].sort(), `${label}: Jonas approved task 2 and made task 3`);
            await shot(`people-tasks-${w}-filtered`);
            await ev(`document.querySelector('#team-panel-tasks .tasks-person-select .filter-menu-btn').click(); true`);
            await waitFor(`!!document.querySelector('#team-panel-tasks .tasks-person-select [role=menuitemcheckbox][data-filter="all"]')`, 'the menu opens again');
            await ev(`document.querySelector('#team-panel-tasks .tasks-person-select [role=menuitemcheckbox][data-filter="all"]').click(); true`);
            await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length === 4`, 'everyone again');
        };
        console.log('2. Rows and the Person filter at 1280');
        await open(1280, 900, false); await shot('people-tasks-1280');
        await check('1280', 1280, 900, false);
        console.log('   \u2713');
        console.log('3. The same on a phone (390)');
        await check('390', 390, 844, true);
        await open(390, 844, true); await shot('people-tasks-390');
        console.log('   \u2713');

        console.log('4. A Coral nobody shares shows none of it: with the people gone, no mark, no created-by line and no Person filter');
        sqliteExec(SESSIONS, `DELETE FROM cloud_link WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')});`);
        sqliteExec(BOARD, `DELETE FROM hub_people WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')});`);
        sqliteExec(BOARD, `DELETE FROM record_actors WHERE board_id = '${B}' AND via_link IS NOT NULL;`);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        const loaded = Page.loadEventFired(); await Page.navigate({ url: `${BASE}/team/${B}/tasks` }); await loaded; await coralReady();
        await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length === 4`, 'the four tasks again', { timeout: 15000 });
        await settle(800);
        assert.equal(await ev(`document.querySelectorAll('#team-panel-tasks .row-person, #team-panel-tasks .row-made, #team-panel-tasks .tasks-person-select').length`), 0, 'a Coral with no one on a Hub is not shared: the Tasks tab looks as it always did');
        console.log('   \u2713');
        console.log('PASS people_tasks_browser');
    } finally { await cleanUp(); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
