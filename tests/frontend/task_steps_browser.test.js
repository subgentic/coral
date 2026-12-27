// A task's history with a person per step, and who asked and answered a question (task #25366, the approved mock "who-sent-what" v2, part 3 and the question of part 1). On a shared Coral the task
// page lists each step oldest first: a person's step starts with their byline (mark, name, where from), an agent's with a plain dot and its name in the sentence; the verdict's words and the commit
// are grey; the time is the hour and minute. An answered question on the board says "Asked by <name> · answered by <name>: "<first line>"". On a Coral nobody shares, the task page has no history
// section. The steps are kept by the server; the people are made the way the connector makes them (stamped rows in the isolated server's database, paused links that dial nothing). Everything it
// adds is removed at the end. With CORAL_SCREENSHOT_DIR set it saves the task page at 1280 (dark), 390 (light) and the board's question.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { sqliteExec, sqliteText } = require('./helpers/sqlite');
const { removeBoards } = require('./helpers/board_cleanup');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');

const DATA = process.env.CORAL_TEST_DATA_DIR || '';
const B = 'steps-25366-' + (Date.now() % 100000);
const LINKS = [['lnk-25366a01', 'https://maya-hub.example.invalid', 'maya-hub'], ['lnk-25366a02', 'https://team-hub.example.invalid', 'team-hub'], ['lnk-25366a03', 'https://app.coralhub.dev', 'Coral Hub']];
const MAYA = ['lnk-25366a01', 'hub-user-0000b001'], JONAS = ['lnk-25366a02', 'hub-user-0000b002'], SOFIA = ['lnk-25366a02', 'hub-user-0000b005'], DEV = ['lnk-25366a03', 'hub-user-0000b003'];
const NAMES = [[...MAYA, 'Maya Chen', 'self'], [...JONAS, 'Jonas Weber', 'self'], [...SOFIA, 'Sofia Rossi', 'self'], [...DEV, 'Dev Patel', 'here']];

(async () => {
    assert.ok(DATA, 'CORAL_TEST_DATA_DIR names the isolated server\'s data folder (run_cdp_suites.mjs sets it)');
    const SESSIONS = path.join(DATA, 'sessions.db'), BOARD = path.join(DATA, 'messageboard.db');
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500)); return r.result.value; };
    const { waitFor, coralReady, settle } = require('./helpers/wait').bind(ev);
    const shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    const theme = t => ev(`(async () => { const sc = await import(${S} + 'settings_core.js'); sc.clearCustomThemeVars(); sc.applyTheme(${JSON.stringify(t)}); return true; })()`);
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }${body ? `, body: ${JSON.stringify(JSON.stringify(body))}` : ''} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const q = s => String(s).replace(/'/g, "''");
    const today = new Date().toISOString().slice(0, 10);
    const at = hm => `${today}T${hm}:00.000000000Z`;
    let launchAcked = false;
    const cleanUp = async () => {
        sqliteExec(SESSIONS, `DELETE FROM cloud_link WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')});`);
        sqliteExec(BOARD, `DELETE FROM hub_people WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')}, 'local'); DELETE FROM record_actors WHERE board_id = '${B}';`);
        if (launchAcked) await restoreLaunchNotice(ev).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {});
    };
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        await Emulation.setTimezoneOverride({ timezoneId: 'UTC' }); // the fixture's times are today's in UTC: the page must read them in UTC whatever the machine's zone (task #25446: under TZ=America/Los_Angeles it showed 'Dec 10 01:12')
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        launchAcked = await quietLaunchNotice(Page, ev, BASE + '/');
        if (launchAcked) await coralReady();

        console.log('1. A team with a task; nobody shares this Coral yet: the task page has no history section');
        for (const [id, title] of [['Orchestrator', 'Orchestrator'], ['Lead Developer', 'Lead Developer']]) {
            const r = await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: title, session_name: `${id.toLowerCase().replace(/ /g, '-')}-${B}` });
            assert.ok(r.status < 300, `subscribe ${id}: ${r.status}`);
        }
        const made = await api('POST', `/api/board/${B}/tasks`, { subscriber_id: 'Operator', title: 'Export times out over 500 lines', body: 'The export page times out.', priority: 'medium' });
        assert.ok(made.status < 300, `task: ${made.status} ${JSON.stringify(made.body)}`);
        const T = made.body.id;
        const steps0 = await api('GET', `/api/board/${B}/tasks/${T}/steps`);
        assert.equal(steps0.status, 200);
        assert.deepEqual(steps0.body.map(s => s.kind), ['created'], 'the server kept the creation');
        assert.equal(steps0.body[0].person, 'local', 'the Operator at this computer made it');
        const openTask = async () => {
            const loaded = Page.loadEventFired(); await Page.navigate({ url: `${BASE}/team/${B}/tasks/${T}` }); await loaded; await coralReady();
            await waitFor(`!!document.querySelector('.team-task-page #team-task-title')`, 'the task page', { timeout: 15000 });
        };
        await openTask();
        await settle(1200);
        assert.equal(await ev(`document.querySelector('.task-steps')`), null, 'not shared: the task page is as it was');
        console.log('   ✓');

        console.log('2. The steps of the mock: three Hubs, an agent, a verdict with words, a reopen with words');
        for (const [l, origin, label] of LINKS) sqliteExec(SESSIONS, `INSERT OR REPLACE INTO cloud_link (link_id, hub_origin, server_id, label, token, state, max_mode, created_at, source) VALUES ('${l}', '${origin}', 'srv-25366', '${q(label)}', '', 'paused', 'interact', '${today}T00:00:00Z', 'added');`);
        for (const [l, u, n, by] of NAMES) sqliteExec(BOARD, `INSERT OR REPLACE INTO hub_people (link_id, hub_user, name, updated_at, set_by) VALUES ('${l}', '${u}', '${q(n)}', '${today}T08:00:00Z', '${by}');`);
        const edit = await api('PATCH', `/api/board/${B}/tasks/${T}`, { subscriber_id: 'Operator', priority: 'high', base_version: 1 });
        assert.ok(edit.status < 300, `the priority edit: ${edit.status} ${JSON.stringify(edit.body)}`);
        // The steps the agents and the Hub people took, as the server writes them (the Go tests prove each write); the people as the connector stamps them.
        const stepRow = (kind, actor, detail, note, hm) => `INSERT INTO task_steps (board_id, task_id, kind, actor, detail, note, at) VALUES ('${B}', ${T}, '${kind}', '${q(actor)}', '${q(detail)}', '${q(note)}', '${at(hm)}');`;
        const stamp = (kind, ref, detail, who, hm) => `INSERT INTO record_actors (board_id, kind, ref, detail, at, via_link, via_hub_user, local) VALUES ('${B}', '${kind}', '${ref}', '${detail}', '${at(hm)}', '${who[0]}', '${who[1]}', 0);`;
        sqliteExec(BOARD, `UPDATE task_steps SET at = '${at('09:12')}' WHERE board_id = '${B}' AND task_id = ${T} AND kind = 'created';
            UPDATE task_steps SET at = '${at('09:21')}' WHERE board_id = '${B}' AND task_id = ${T} AND kind = 'edited';
            UPDATE task_versions SET created_at = '${today}T09:21:00Z' WHERE task_id = ${T} AND version = 2;
            UPDATE board_tasks SET created_at = '${today}T09:12:00Z' WHERE id = ${T};
            DELETE FROM record_actors WHERE board_id = '${B}';
            ${stamp('task_step', T, sqliteText(BOARD, `SELECT id FROM task_steps WHERE board_id = '${B}' AND task_id = ${T} AND kind = 'created'`).trim(), MAYA, '09:12')}
            ${stamp('task_edit', T, '2', DEV, '09:21')}
            ${stepRow('assigned', 'Orchestrator', 'Lead Developer', '', '09:13')}
            ${stepRow('submitted', 'Lead Developer', '4c1e9a2', '', '09:48')}
            ${stepRow('approved', 'Operator', '', 'Tested with 1,200 lines.', '09:55')}
            ${stepRow('reopened', 'Operator', '', 'Still slow on the old server.', '10:20')}`);
        for (const [kind, who, hm] of [['approved', SOFIA, '09:55'], ['reopened', JONAS, '10:20']]) sqliteExec(BOARD, stamp('task_step', T, sqliteText(BOARD, `SELECT id FROM task_steps WHERE board_id = '${B}' AND task_id = ${T} AND kind = '${kind}'`).trim(), who, hm));
        const steps = await api('GET', `/api/board/${B}/tasks/${T}/steps`);
        assert.equal(steps.status, 200);
        assert.deepEqual(steps.body.map(s => s.kind), ['created', 'assigned', 'edited', 'submitted', 'approved', 'reopened']);
        const raw = JSON.stringify(steps.body);
        assert.ok(!raw.includes('hub-user-') && !raw.includes('lnk-'), 'the steps carry opaque keys, never the stamp');
        assert.ok(!/Maya|Jonas|Sofia|Patel|patel/.test(raw), 'and never a name');
        console.log('   ✓');

        const rows = () => ev(`[...document.querySelectorAll('.task-steps .hrow')].map(r => { const by = r.querySelector('.by:not(.agent)'); return { who: by ? by.querySelector('b').textContent : '', via: by ? by.querySelector('.via').textContent : '', mark: by ? (by.querySelector('.pav') || {}).textContent || '' : '', agent: !!r.querySelector('.by.agent .av'), did: r.querySelector('.hw').textContent, mute: [...r.querySelectorAll('.hw .mute')].map(m => m.textContent), when: r.querySelector('.age').textContent }; })`);
        console.log('3. The task page at 1280 (dark): a byline first on each person\'s step, the agent\'s name in its sentence, the words grey, the time');
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(); await theme('dark');
        await openTask();
        await waitFor(`document.querySelectorAll('.task-steps .hrow').length === 6`, 'six steps', { timeout: 15000 });
        await settle(300);
        const r = await rows();
        assert.deepEqual(r.map(x => [x.who, x.via, x.mark]), [['Maya Chen', 'maya-hub', 'MC'], ['', '', ''], ['Dev Patel', 'Coral Hub', 'DP'], ['', '', ''], ['Sofia Rossi', 'team-hub', 'SR'], ['Jonas Weber', 'team-hub', 'JW']]);
        assert.deepEqual(r.map(x => x.did), ['created the task', 'Orchestrator assigned it to Lead Developer', 'changed the priority to high', 'Lead Developer sent it for review commit 4c1e9a2', 'approved it "Tested with 1,200 lines."', 'reopened it "Still slow on the old server."']);
        assert.deepEqual(r.map(x => x.agent), [false, true, false, true, false, false], 'an agent\'s step has the plain dot mark');
        assert.deepEqual(r[3].mute, ['commit 4c1e9a2']);
        assert.deepEqual(r[4].mute, ['"Tested with 1,200 lines."']);
        assert.deepEqual(r.map(x => x.when), ['09:12', '09:13', '09:21', '09:48', '09:55', '10:20'], 'the hour and minute (TZ=UTC)');
        assert.equal(await ev(`(() => { const dt = [...document.querySelectorAll('.team-task-page dt')].find(d => d.textContent === 'Created by'); return dt.nextElementSibling.querySelector('.by b').textContent; })()`), 'Maya Chen', 'the facts\' Created by names the same person as the history');
        const geo = await ev(`(() => { const row = document.querySelector('.task-steps .hrow'), cs = getComputedStyle(row); return { cols: cs.gridTemplateColumns.split(' ').length, first: cs.gridTemplateColumns.split(' ')[0], muted: getComputedStyle(document.querySelector('.task-steps .hw .mute')).color !== getComputedStyle(document.querySelector('.task-steps .hw')).color, label: document.querySelector('.task-steps h3').textContent, list: document.querySelector('.task-steps .hl').getAttribute('role'), items: document.querySelectorAll('.task-steps [role="listitem"]').length }; })()`);
        assert.deepEqual([geo.cols, geo.first, geo.muted, geo.label, geo.list, geo.items], [3, '290px', true, 'History', 'list', 6]);
        assert.equal(await ev(`document.querySelector('.task-steps .by[role="button"]').getAttribute('aria-label')`), 'Maya Chen, maya-hub', 'the byline opens the person\'s card');
        await ev(`document.querySelector('.task-steps').scrollIntoView({ block: 'center' }); true`);
        await shot('task-steps-1280-dark');
        console.log('   ✓');

        console.log('4. A phone (390, light): the sentence goes under the byline; nothing runs out of the row');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(); await theme('light');
        await openTask();
        await waitFor(`document.querySelectorAll('.task-steps .hrow').length === 6`, 'six steps at 390', { timeout: 15000 });
        await settle(300);
        const phone = await ev(`(() => { const rows = [...document.querySelectorAll('.task-steps .hrow')]; return { over: rows.filter(r => r.scrollWidth > r.clientWidth + 1).length, under: rows.every(r => r.querySelector('.hw').getBoundingClientRect().top >= r.querySelector('.by').getBoundingClientRect().bottom - 1) }; })()`);
        assert.deepEqual(phone, { over: 0, under: true });
        await ev(`document.querySelector('.task-steps').scrollIntoView({ block: 'start' }); true`);
        await shot('task-steps-390-light');

        // #29611 revalidates even a managed Hub name set here before the address ban.
        sqliteExec(BOARD, `UPDATE hub_people SET name = 'dev.patel@example.com' WHERE link_id = '${DEV[0]}' AND hub_user = '${DEV[1]}';`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        await openTask();
        await waitFor(`document.querySelectorAll('.task-steps .hrow .by b').length >= 4`, 'history bylines after reload', { timeout: 15000 });
        const legacy = (await rows())[2];
        assert.deepEqual([legacy.who, legacy.via, legacy.mark], ['Operator', 'Coral Hub', 'Op']);
        assert.ok(!(await ev(`document.querySelector('.task-steps').textContent`)).includes('dev.patel@example.com'));
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        console.log('   ✓');

        console.log('5. The board: a person asks, an agent answers; the question says who asked and who answered');
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        const ask = await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Operator', content: '@Lead Developer which database should the staging server use?', ask: true });
        assert.ok(ask.status < 300, `ask: ${ask.status} ${JSON.stringify(ask.body)}`);
        sqliteExec(BOARD, `UPDATE board_messages SET origin = 'hub_operator', hub_user = '${JONAS[1]}', via_link = '${JONAS[0]}', via_hub_user = '${JONAS[1]}' WHERE id = ${Number(ask.body.id)};`);
        const open1 = await api('GET', `/api/board/${B}/messages/all?limit=50`);
        const asked = (open1.body.messages || open1.body).find(m => m.id === ask.body.id);
        assert.ok(asked && asked.ask && !asked.ask.answered && !asked.ask.answer, `open: no answer yet ${JSON.stringify(asked && asked.ask)}`);
        const reply = await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Lead Developer', content: 'The copy from Monday.\nIt has the fixes.', reply_to: ask.body.id });
        assert.ok(reply.status < 300, `reply: ${reply.status}`);
        const all = await api('GET', `/api/board/${B}/messages/all?limit=50`);
        const done = (all.body.messages || all.body).find(m => m.id === ask.body.id);
        assert.equal(done.ask.answered, true);
        assert.deepEqual([done.ask.answer.message_id, done.ask.answer.from, done.ask.answer.text, done.ask.answer.person || ''], [reply.body.id, 'Lead Developer', 'The copy from Monday.', '']);
        await theme('dark');
        const loaded = Page.loadEventFired(); await Page.navigate({ url: `${BASE}/team/${B}/messages` }); await loaded; await coralReady();
        const qrow = `document.querySelector('#mb-messages > .mb-message[data-message-id="${Number(ask.body.id)}"]')`;
        await waitFor(`!!${qrow}`, 'the question on the board', { timeout: 15000 });
        await ev(`${qrow}.querySelector('.mb-row-toggle')?.click(); true`);
        await waitFor(`!!${qrow}.querySelector('.mb-ask-line')`, 'the question\'s answered line', { timeout: 8000 });
        assert.equal(await ev(`${qrow}.querySelector('.mb-ask-line').textContent`), 'Asked by Jonas Weber · answered by Lead Developer: "The copy from Monday."');
        await ev(`${qrow}.scrollIntoView({ block: 'center' }); true`);
        await shot('task-steps-board-question-1280-dark');
        console.log('   ✓');
        console.log('task_steps_browser: ok');
    } finally {
        await cleanUp();
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
