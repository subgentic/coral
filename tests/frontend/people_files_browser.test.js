// Who made each file version, comment and verdict on a shared Coral (task #25368, mock "who-sent-what" v2 part 4): the version list says who uploaded a version, the comment list gives each person's comment its person (the shared mark and byline), and the
// decision on a file names its decider. The makers are real: stamped records in the isolated server's database (as people_byline_browser makes them), read through GET /api/record-actors, with names from GET /api/people. The file and comment lists
// themselves are the page's own fetches, served here; an agent's comment keeps its own look. With CORAL_SCREENSHOT_DIR set it saves the 1280 shot.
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
const B = 'people-25368-' + (Date.now() % 100000);
const LINKS = [['lnk-25368a01', 'https://maya-hub.example.invalid', 'maya-hub'], ['lnk-25368a02', 'https://team-hub.example.invalid', 'team-hub']];
const MAYA = ['lnk-25368a01', 'hub-user-0000b001'], JONAS = ['lnk-25368a02', 'hub-user-0000b002'], DEV = ['lnk-25368a02', 'hub-user-0000b003'], OPER = ['lnk-25368a02', 'hub-user-0000b004'];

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
    const record = (board, kind, ref, detail, who, at) => {
        const [link, user] = Array.isArray(who) ? who : [null, null];
        sqliteExec(BOARD, `INSERT INTO record_actors (board_id, kind, ref, detail, at, via_link, via_hub_user, local) VALUES ('${board}', '${kind}', '${ref}', '${detail}', '${at}', ${link ? `'${link}'` : 'NULL'}, ${user ? `'${user}'` : 'NULL'}, ${who === 'local' ? 1 : 0});`);
    };
    const V1 = '1'.repeat(64), V2 = '2'.repeat(64), V3 = '3'.repeat(64), V4 = '4'.repeat(64);
    const cleanAll = async () => { sqliteExec(BOARD, `DELETE FROM record_actors WHERE board_id = '${B}' OR (board_id = '' AND kind = 'artifact_comment' AND ref IN ('9001','9002','9003','9004'));`); await cleanUp(); };
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        launchAcked = await quietLaunchNotice(Page, ev, BASE + '/');
        if (launchAcked) await coralReady();

        console.log('1. Two Hub people and the person at this computer, and who made what (stamped records)');
        for (const [l, origin, label] of LINKS) sqliteExec(SESSIONS, `INSERT OR REPLACE INTO cloud_link (link_id, hub_origin, server_id, label, token, state, max_mode, created_at, source) VALUES ('${l}', '${origin}', 'srv-25368', '${q(label)}', '', 'paused', 'full', '2026-12-09T08:00:00Z', 'test');`);
        for (const [who, name] of [[MAYA, 'Maya Chen'], [JONAS, 'Jonas Weber'], [DEV, 'dev.patel@example.com']]) sqliteExec(BOARD, `INSERT OR REPLACE INTO hub_people (link_id, hub_user, name, updated_at, set_by) VALUES ('${who[0]}', '${who[1]}', '${q(name)}', '2026-12-09T08:55:00Z', 'self');`);
        assert.equal((await api('PUT', '/api/people/local/name', { name: 'Alex Kim' })).status, 200);
        record(B, 'artifact_version', V1, '', MAYA, '2026-12-09T09:00:00Z');
        record(B, 'artifact_version', V2, '', 'local', '2026-12-09T09:10:00Z');
        record(B, 'artifact_version', V4, '', DEV, '2026-12-09T09:30:00Z');
        record(B, 'artifact_decision', V3, 'approved', JONAS, '2026-12-09T09:20:00Z');
        record('', 'artifact_comment', '9001', '', MAYA, '2026-12-09T09:01:00Z');
        record('', 'artifact_comment', '9002', '', JONAS, '2026-12-09T09:02:00Z');
        record('', 'artifact_comment', '9003', '', 'local', '2026-12-09T09:03:00Z');
        record('', 'artifact_comment', '9005', '', OPER, '2026-12-09T09:05:00Z');
        console.log('   \u2713');

        console.log('2. The read: record-actors answers the makers of several refs at once, as keys only');
        const read = (kind, board, refs) => api('GET', `/api/record-actors?kind=${kind}&board=${board}&refs=${refs.join(',')}`);
        const vs = (await read('artifact_version', B, [V1, V2, V3])).body.by_ref;
        assert.deepEqual(Object.keys(vs).sort(), [V1, V2].sort(), 'only the versions a person shared');
        assert.match(vs[V1][0].person, /^p-[0-9a-f]{16}$/); assert.equal(vs[V2][0].person, 'local');
        assert.ok(!JSON.stringify(vs).includes('hub-user-'), 'keys only, never the stamp');
        assert.equal((await read('artifact_comment', '', ['9001', '9004'])).body.by_ref['9004'], undefined);
        assert.equal((await api('GET', `/api/record-actors?kind=artifact_comment&refs=${Array.from({ length: 150 }, (_, i) => 'x' + i).join(',')}`)).status, 200, 'a long list is cut, not refused');
        console.log('   \u2713');

        const prep = async (w, h, mobile) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        };
        await prep(1280, 900, false);

        console.log('3. The version list: a person\'s upload says who, an agent\'s keeps its words');
        const listed = await ev(`(async () => {
            const prefix = window.__coralStatic || '/static/', original = window.fetch;
            window.fetch = (url, opts) => { const u = new URL(String(url), location.origin); return u.pathname === '/api/artifacts/${V3}/versions' ? Promise.resolve(new Response(JSON.stringify([
                { version: 1, digest: '${V1}', at: '2026-12-09T09:00:00Z', role: 'operator' }, { version: 2, digest: '${V2}', at: '2026-12-09T09:10:00Z', role: 'operator' }, { version: 3, digest: '${V3}', at: '2026-12-09T09:20:00Z', uploader: 'Lead Developer' }, { version: 4, digest: '${V4}', at: '2026-12-09T09:30:00Z', role: 'operator' }]), { headers: { 'Content-Type': 'application/json' } })) : original(url, opts); };
            const m = await import(prefix + 'artifact_version_list.js');
            const dlg = await m.openVersionList({ hex: '${V3}', board: '${B}', name: 'Invoice export.html', current: { hex: '${V3}' }, earlier: [], open: () => {} });
            return [...dlg.querySelectorAll('.version-list-entry')].map(li => ({ n: li.dataset.version, who: li.querySelector('.version-list-by').textContent.replace(/\\s+/g, ' ').trim(), by: li.querySelector('.version-list-by .by:not(.agent) b')?.textContent || '', mark: li.querySelector('.version-list-by .row-person')?.textContent || '', agentMark: li.querySelector('.version-list-by .by.agent .av')?.textContent || '', time: li.querySelector('.version-list-time')?.textContent || '', oneLine: (r => Math.abs((r(li.querySelector('.version-list-by')).top + r(li.querySelector('.version-list-by')).bottom) / 2 - (r(li.querySelector('.version-list-time')).top + r(li.querySelector('.version-list-time')).bottom) / 2) < 6)(e => e.getBoundingClientRect()) }));
        })()`);
        assert.equal(listed.length, 4, JSON.stringify(listed));
        assert.deepEqual([listed[0].by, listed[0].mark], ['Maya Chen', 'MC']); assert.match(listed[0].who, /Maya Chen/);
        assert.deepEqual([listed[1].by, listed[1].mark], ['Alex Kim', 'AK']);
        assert.equal(listed[2].by, '', 'an agent\'s version has no person'); assert.match(listed[2].who, /Lead Developer/); assert.equal(listed[2].agentMark, 'LD', 'an agent\'s version has a mark too');
        assert.deepEqual([listed[3].by, listed[3].mark], ['dev.patel@example.com', 'DP']);
        assert.ok(listed.every(v => v.time && v.oneLine), 'the mark, the name and the time are on one line: ' + JSON.stringify(listed.map(v => v.oneLine)));
        await shot('people-files-versions-1280');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await waitFor(`window.innerWidth === 390`, 'the phone width');
        await shot('people-files-versions-390');
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        console.log('   \u2713');

        console.log('4. The comments: each person\'s comment carries the key of its writer; an agent\'s and a deleted one carry none');
        const comments = await ev(`(async () => {
            const prefix = window.__coralStatic || '/static/', original = window.fetch;
            const mk = (id, kind, name, deleted) => ({ id, parent_id: null, anchor: { whole: true }, body: 'x', author: { kind, issuer: 'i', subject: 's' + id, name }, created_at: '2026-12-09T09:0' + (id - 9000) + ':00Z', deleted: !!deleted, can: {} });
            window.fetch = (url, opts) => { const u = new URL(String(url), location.origin); return u.pathname === '/api/artifacts/${V3}/comments' ? Promise.resolve(new Response(JSON.stringify({ comments: [mk(9001, 'owner', 'You'), mk(9002, 'owner', 'You'), mk(9003, 'owner', 'You'), mk(9004, 'agent', 'QA Engineer')], you: { can_comment: true } }), { headers: { 'Content-Type': 'application/json' } })) : original(url, opts); };
            const api = await import(prefix + 'artifact_comments_api.js');
            return (await api.listComments('${V3}', undefined, '${B}', false)).comments.map(c => [c.id, c.personKey || '']);
        })()`);
        assert.match(comments[0][1], /^p-[0-9a-f]{16}$/); assert.match(comments[1][1], /^p-[0-9a-f]{16}$/); assert.notEqual(comments[0][1], comments[1][1]);
        assert.equal(comments[2][1], 'local'); assert.equal(comments[3][1], '', 'an agent\'s comment');
        console.log('   \u2713');

        console.log('4b. The comment list in the viewer: a person\'s comment has the shared mark and byline; an agent\'s keeps its circle and name');
        await prep(1280, 900, false);
        await ev(`(() => { const real = window.fetch, json = o => Promise.resolve(new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } }));
            const mk = (id, kind, name, body) => ({ id, parent_id: null, anchor: { whole: true }, body, author: { kind, issuer: 'i', subject: 's' + id, name }, created_at: '2026-12-09T09:0' + (id - 9000) + ':00Z', deleted: false, mine: false, can: { reply: true, edit: false, delete: false, resolve: true } });
            window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                if (url.includes('/api/team-artifacts')) return json({ artifacts: [{ id: '${V3}', uri: 'coral://artifacts/${V3}', board_id: '${B}', team: 'billing', available: true, filename: 'report.md', tags: ['approved', 'read'], review: { at: '2026-12-09T09:20:00Z' } }], total: 1, has_more: false, tag_counts: {} });
                if (url.includes('/api/artifacts/${V3}/comments') && m === 'GET') return json({ comments: [mk(9001, 'owner', 'You', 'The table on page 2 is cut at the right.'), mk(9004, 'agent', 'QA Engineer', 'Fixed in version 3: the table now wraps.'), mk(9005, 'owner', 'You', 'Can we add the totals per customer?'), mk(9002, 'owner', 'You', 'Looks right on my screen too.'), mk(9003, 'owner', 'You', 'Approved from here.')], locked: false, you: { kind: 'owner', can_comment: true, can_lock: true } });
                if (url.includes('/api/artifacts/${V3}')) return Promise.resolve(new Response('# Invoice export report\\n\\nAll tests pass.', { status: 200, headers: { 'Content-Type': 'text/markdown' } }));
                return real(u, o); }; return true; })()`);
        await ev(`(async () => { const v = await import((window.__coralStatic || '/static/') + 'artifact_viewer.js'); v.openArtifactViewer('${V3}', { filename: 'report.md', board: '${B}' }); return true; })()`);
        await waitFor(`!!document.querySelector('.ac-toggle')`, 'the comments toggle');
        await ev(`(() => { const t = document.querySelector('.ac-toggle'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); return true; })()`);
        await waitFor(`document.querySelectorAll('#artifact-viewer .ac-card').length >= 5`, 'the four comments');
        const cards = await ev(`[...document.querySelectorAll('#artifact-viewer .ac-entry')].map(e => ({ id: e.dataset.id, mark: e.querySelector('.row-person')?.textContent || '', marks: e.querySelectorAll('.row-person').length, by: e.querySelector('.ac-meta .by b')?.textContent || '', circle: !!e.querySelector('.ac-avatar'), kind: e.querySelector('.ac-kind')?.textContent || '' }))`);
        const card = id => cards.find(c => c.id === String(id));
        assert.deepEqual([card(9001).mark, card(9001).by, card(9001).circle], ['MC', 'Maya Chen', false]);
        assert.deepEqual([card(9002).mark, card(9002).by], ['JW', 'Jonas Weber']);
        assert.deepEqual([card(9003).mark, card(9003).by], ['AK', 'Alex Kim']);
        assert.deepEqual([card(9004).mark, card(9004).by, card(9004).circle], ['', '', true], 'an agent keeps its circle and name');
        assert.ok([9001, 9002, 9003].every(id => card(id).marks === 1), 'one mark a comment: the avatar slot\'s, not a second one in the byline');
        assert.equal(card(9001).kind, '', 'a person with a byline needs no "owner" chip');
        assert.deepEqual([card(9005).mark, card(9005).by], ['Op', 'Operator'], 'a person with no name yet: the dashed Op mark');
        const ticks = await ev(`({ kinds: document.querySelectorAll('#artifact-viewer .ac-kind').length, times: [...document.querySelectorAll('#artifact-viewer .ac-entry .ac-time')].map(t => t.textContent) })`);
        assert.equal(ticks.kinds, 0, 'no "agent" or "owner" label: the mark and the name say who');
        assert.ok(ticks.times.length >= 5 && ticks.times.every(t => /\d{1,2}:\d{2}/.test(t) && !/ago/.test(t)), 'the clock time, as the mock draws it: ' + JSON.stringify(ticks.times));
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-review-strip .by')`, 'the decider beside the state');
        const strip = await ev(`(() => { const by = document.querySelector('#artifact-viewer .artifact-review-strip'); return { pill: by.querySelector('.chip')?.textContent || '', time: by.querySelector('.artifact-review-strip-time')?.textContent || '', name: by.querySelector('b')?.textContent || '', mark: by.querySelector('.row-person')?.textContent || '', shown: by.getClientRects().length > 0, state: document.querySelector('#artifact-viewer .artifact-review-state')?.textContent || '' }; })()`);
        assert.equal(strip.pill, 'Approved'); assert.match(strip.time, /\d{1,2}:\d{2}/); assert.equal(strip.name, 'Jonas Weber'); assert.equal(strip.mark, 'JW'); assert.ok(strip.shown, 'the verdict strip draws'); assert.match(strip.state, /^Approved/);
        await shot('people-files-verdict-1280');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await waitFor(`window.innerWidth === 390`, 'the phone width');
        await shot('people-files-verdict-390');
        await ev(`(() => { const t = document.querySelector('.ac-toggle'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); return true; })()`);
        await waitFor(`document.querySelectorAll('#artifact-viewer .ac-card').length >= 5`, 'the four comments at 390');
        await shot('people-files-comments-390');
        await ev(`document.documentElement.setAttribute('data-theme', 'light'); true`);
        await shot('people-files-comments-390-light');
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await waitFor(`window.innerWidth === 1280`, 'the desktop width again');
        await shot('people-files-verdict-1280-light');
        await ev(`document.documentElement.removeAttribute('data-theme'); true`);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await shot('people-files-comments-1280');
        console.log('   \u2713');

        console.log('5. A Coral nobody shares shows none of it: the version list has no byline');
        sqliteExec(SESSIONS, `DELETE FROM cloud_link WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')});`);
        sqliteExec(BOARD, `DELETE FROM hub_people WHERE link_id IN (${LINKS.map(l => `'${l[0]}'`).join(',')});`);
        await prep(1280, 900, false);
        const bare = await ev(`(async () => {
            const prefix = window.__coralStatic || '/static/', original = window.fetch;
            window.fetch = (url, opts) => { const u = new URL(String(url), location.origin); return u.pathname === '/api/artifacts/${V3}/versions' ? Promise.resolve(new Response(JSON.stringify([
                { version: 1, digest: '${V1}', at: '2026-12-09T09:00:00Z', role: 'operator' }, { version: 2, digest: '${V2}', at: '2026-12-09T09:10:00Z', role: 'operator' }]), { headers: { 'Content-Type': 'application/json' } })) : original(url, opts); };
            const m = await import(prefix + 'artifact_version_list.js');
            const dlg = await m.openVersionList({ hex: '${V3}', board: '${B}', name: 'Invoice export.html', current: { hex: '${V3}' }, earlier: [], open: () => {} });
            return [dlg.querySelectorAll('.by').length, dlg.textContent.includes('You')];
        })()`);
        assert.deepEqual(bare, [0, true], 'a Coral with no one on a Hub says "You" as before');
        console.log('   \u2713');
        console.log('PASS people_files_browser');
    } finally { await cleanAll(); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
