// Who asked, answered and decided on the Inbox's Done rows of a shared Coral (task #25389, slice c2 of the approved mock "who-sent-what" v2, part 3): a decided file says "approved by X" and a question "asked by X" then "answered by Y",
// each with the mark of the person who acted in the row's right column; an agent's row keeps its own look. The server's answer is the page's own fetch of /api/activity, served here with the person keys the server sends (the Go test covers the server);
// the people are real: stamped Hub links and names in the isolated server's database, as people_tasks_browser makes them. With CORAL_SCREENSHOT_DIR set it saves the 1280 and 390 shots.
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
const B = 'people-25389-' + (Date.now() % 100000);
const LINKS = [['lnk-25389a01', 'https://maya-hub.example.invalid', 'maya-hub'], ['lnk-25389a02', 'https://team-hub.example.invalid', 'team-hub']];
const MAYA = ['lnk-25389a01', 'hub-user-0000b001'], JONAS = ['lnk-25389a02', 'hub-user-0000b002'];

(async () => {
    assert.ok(DATA, 'CORAL_TEST_DATA_DIR names the isolated server\'s data folder (run_cdp_suites.mjs sets it)');
    const SESSIONS = path.join(DATA, 'sessions.db'), BOARD = path.join(DATA, 'messageboard.db');
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500)); return r.result.value; };
    const { waitFor, coralReady, settle } = require('./helpers/wait').bind(ev);
    const shot = require('./helpers/browser_shot')(Page);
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
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        launchAcked = await quietLaunchNotice(Page, ev, BASE + '/');
        if (launchAcked) await coralReady();

        console.log('1. Two Hub people and the person at this computer');
        for (const [l, origin, label] of LINKS) sqliteExec(SESSIONS, `INSERT OR REPLACE INTO cloud_link (link_id, hub_origin, server_id, label, token, state, max_mode, created_at, source) VALUES ('${l}', '${origin}', 'srv-25389', '${q(label)}', '', 'paused', 'full', '2026-12-09T08:00:00Z', 'test');`);
        for (const [who, name] of [[MAYA, 'Maya Chen'], [JONAS, 'Jonas Weber']]) sqliteExec(BOARD, `INSERT OR REPLACE INTO hub_people (link_id, hub_user, name, updated_at, set_by) VALUES ('${who[0]}', '${who[1]}', '${q(name)}', '2026-12-09T08:55:00Z', 'self');`);
        assert.equal((await api('PUT', '/api/people/local/name', { name: 'Alex Kim' })).status, 200);
        const people = (await api('GET', '/api/people')).body;
        const keyOf = name => (people.people || people).find(p => p.name === name)?.key;
        const maya = keyOf('Maya Chen'), jonas = keyOf('Jonas Weber'), alex = keyOf('Alex Kim');
        assert.ok(maya && jonas && alex, 'the three people have keys: ' + JSON.stringify(people).slice(0, 300));
        console.log('   \u2713');

        console.log('2. The Done rows: an answered question, an approved file, a file sent back, and a question an agent asked and the Operator answered');
        const rows = [
            { id: 4, at: '2026-12-09T09:30:00Z', actor: 'local', action: 'answer', item_kind: 'question', item_id: '41', title: 'Which database should the staging server use?', note: 'The copy from Monday.', team: B, source: 'local', asked_person: jonas, person: maya, hint: 'phone', surface: 'inbox' },
            { id: 3, at: '2026-12-09T09:20:00Z', actor: 'local', action: 'approve', item_kind: 'file', item_id: 'a'.repeat(64), version: 'a'.repeat(64), title: 'Invoice export: test report', team: B, source: 'local', person: maya },
            { id: 2, at: '2026-12-09T09:10:00Z', actor: 'local', action: 'changes', item_kind: 'file', item_id: 'b'.repeat(64), version: 'b'.repeat(64), title: 'Billing dashboard mock', note: 'Wider table', team: B, source: 'local', person: jonas },
            { id: 1, at: '2026-12-09T09:00:00Z', actor: 'local', action: 'answer', item_kind: 'question', item_id: '42', title: 'Ship the release?', note: 'Yes', team: B, source: 'local', asked: 'Lead', person: alex },
        ];
        const open = async (w, h, mobile) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
            await ev(`(async () => {
                const prefix = window.__coralStatic || '/static/', original = window.fetch;
                window.fetch = (url, opts) => new URL(String(url), location.origin).pathname === '/api/activity' ? Promise.resolve(new Response(JSON.stringify({ actions: ${JSON.stringify(rows)}, check: { intact: true, rows: ${rows.length} } }), { headers: { 'Content-Type': 'application/json' } })) : original(url, opts);
                localStorage.setItem('coral-inbox-activity-filters', JSON.stringify({ important: false }));
                window.switchNavTab('hub-inbox');
                await (await import(prefix + 'inbox_sidebar.js')).openInboxGroup('activity');
            })()`);
            await waitFor(`document.querySelectorAll('#group-table-view .al-row').length === ${rows.length}`, 'the four Done rows', { timeout: 15000 });
            await waitFor(`document.querySelectorAll('#group-table-view .row-person').length === 4`, 'a person\'s mark on each', { timeout: 15000 });
            await settle(300);
        };
        const read = () => ev(`[...document.querySelectorAll('#group-table-view .al-row')].map(r => ({ title: r.querySelector('.ir-name')?.textContent.trim(), mark: r.querySelector('.row-person')?.textContent.trim() || '', line: r.querySelector('.ir-context')?.textContent.replace(/\\s+/g, ' ').trim() || '', tips: [...r.querySelectorAll('.activity-operator')].map(n => n.title), markRight: !!r.querySelector('.ir-side .row-person') }))`);
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await open(w, h, mobile);
            const got = await read(), by = t => got.find(x => x.title.includes(t));
            const label = w + 'px';
            const [asked, answered] = by('staging server').tips;
            assert.match(asked, /Jonas Weber/);
            assert.doesNotMatch(asked, /Phone|Inbox/);
            assert.match(answered, /Maya Chen.*Phone.*Inbox/);
            assert.ok(![maya, jonas].some(key => (asked + answered).includes(key)));
            assert.equal(by('staging server').mark, 'MC', `${label}: Maya answered`);
            assert.match(by('staging server').line, /asked by Jonas Weber/); assert.match(by('staging server').line, /answered by Maya Chen/);
            assert.equal(by('Invoice export').mark, 'MC'); assert.match(by('Invoice export').line, /approved by Maya Chen/);
            assert.equal(by('Billing dashboard').mark, 'JW'); assert.match(by('Billing dashboard').line, /sent back by Jonas Weber/);
            assert.equal(by('Ship the release').mark, 'AK', `${label}: the person at this computer`); assert.match(by('Ship the release').line, /answered by Alex Kim/); assert.doesNotMatch(by('Ship the release').line, /asked by/, `${label}: an agent asked: no person`);
            if (w === 1280) assert.ok(got.every(x => x.markRight), 'the mark is in the right column, as the mock draws it');
            assert.equal(await ev(`getComputedStyle(document.querySelector('#group-table-view .row-did')).fontWeight`), '600', `${label}: what they did is bold`);
            await shot(`people-inbox-done-${w}`);
        }
        console.log('   \u2713');

        console.log('2b. Needs you: a goal Maya made and a task Alex made (Jonas approved it last) show the person, as the mock draws the Inbox goal and task rows');
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Invoices export works for every customer', outcome: 'o', done_when: 'd' });
        assert.equal(g.status, 201, JSON.stringify(g));
        const goalId = g.body.id || g.body.goal?.id;
        const t = await api('POST', `/api/board/${B}/tasks`, { title: 'Export times out over 500 lines', body: 'x', created_by: 'Operator', priority: 'medium', goal_id: goalId });
        assert.ok(t.status < 300, JSON.stringify(t));
        const taskId = t.body.id || t.body.task.id;
        const actor = (kind, ref, detail, who, at) => { const [link, user] = Array.isArray(who) ? who : [null, null]; sqliteExec(BOARD, `INSERT INTO record_actors (board_id, kind, ref, detail, at, via_link, via_hub_user, local) VALUES ('${B}', '${kind}', '${ref}', '${detail}', '${at}', ${link ? `'${link}'` : 'NULL'}, ${user ? `'${user}'` : 'NULL'}, ${who === 'local' ? 1 : 0});`); };
        sqliteExec(BOARD, `DELETE FROM record_actors WHERE board_id = '${B}' AND kind IN ('task_create', 'goal_create');`);
        actor('goal_create', goalId, '', MAYA, '2026-12-09T09:00:00Z');
        actor('task_create', taskId, '', 'local', '2026-12-09T09:01:00Z');
        actor('task_verdict', taskId, 'approve', JONAS, '2026-12-09T09:05:00Z');
        const asks = [{ board: B, board_label: B, kind: 'ask', id: 777, asker: 'Orchestrator', goal_id: goalId, goal_title: 'Invoices export works for every customer', task_id: taskId, task_title: 'Export times out over 500 lines', text: 'Which database should the staging server use?', at: '2026-12-09T09:30:00Z' }];
        const needs = async (w, h, mobile) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await ev(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('coral-inbox-group-mode', 'goal'); localStorage.setItem('coral-inbox-needs-show-tasks', 'on'); true`); // task #28914: a fresh Needs you is not grouped; this suite reads the grouped list
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
            await ev(`(() => { const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(${JSON.stringify(asks)}), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`); await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!document.querySelector('#group-table-view .nl-goal') && !!document.querySelector('#group-table-view .nl-task')`, 'the goal head and its task row', { timeout: 15000 });
            await waitFor(`document.querySelectorAll('#group-table-view .nl-goal .row-person, #group-table-view .nl-task .row-person').length === 2`, 'a mark on the goal and the task', { timeout: 15000 });
            await settle(300);
            const row = sel => ev(`(() => { const r = document.querySelector('#group-table-view ${sel}'); return { mark: r.querySelector('.row-person')?.textContent || '', line: r.querySelector('.ir-context')?.textContent.replace(/\\s+/g, ' ').trim() || '', shown: !!r.querySelector('.ir-context')?.getClientRects().length, right: !!r.querySelector('.ir-side .row-person') }; })()`);
            const goal = await row('.nl-goal'), task = await row('.nl-task');
            assert.equal(goal.mark, 'MC', `${w}px: Maya made the goal`); assert.match(goal.line, /created by Maya Chen/);
            assert.equal(task.mark, 'JW', `${w}px: Jonas approved the task last`); assert.match(task.line, /created by Alex Kim/); assert.match(task.line, /approved by Jonas Weber/);
            assert.ok(goal.shown && task.shown, `${w}px: the second line is drawn on both rows`);
            if (w === 1280) assert.ok(goal.right && task.right, 'the mark is in the right column');
            if (w === 390) assert.doesNotMatch(goal.line, /\d+ (to review|questions?|permissions?|new)\b/, '390px: on a phone the goal head keeps only who made it, no count (mock c504dec0, task #26221): ' + goal.line);
            await shot(`people-inbox-needs-${w}`);
        };
        await needs(1280, 900, false); await needs(390, 844, true);
        console.log('   \u2713');

        console.log('3. A Coral nobody shares shows none of it');
        sqliteExec(SESSIONS, `DELETE FROM cloud_link WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')});`);
        sqliteExec(BOARD, `DELETE FROM hub_people WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')});`);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        await ev(`(async () => {
            const prefix = window.__coralStatic || '/static/', original = window.fetch;
            window.fetch = (url, opts) => new URL(String(url), location.origin).pathname === '/api/activity' ? Promise.resolve(new Response(JSON.stringify({ actions: ${JSON.stringify(rows)}, check: { intact: true, rows: ${rows.length} } }), { headers: { 'Content-Type': 'application/json' } })) : original(url, opts);
            localStorage.setItem('coral-inbox-activity-filters', JSON.stringify({ important: false }));
            window.switchNavTab('hub-inbox');
            await (await import(prefix + 'inbox_sidebar.js')).openInboxGroup('activity');
        })()`);
        await waitFor(`document.querySelectorAll('#group-table-view .al-row').length === ${rows.length}`, 'the four Done rows again', { timeout: 15000 });
        await settle(800);
        assert.equal(await ev(`document.querySelectorAll('#group-table-view .row-person, #group-table-view .row-did').length`), 0, 'with no one on a Hub, the rows are as they were');
        console.log('   \u2713');
        console.log('PASS people_inbox_browser');
    } finally { await cleanUp(); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
