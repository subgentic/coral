// Comments on a goal against the REAL isolated server (#11955): the goal page's Comments tab lists the threads as shared rows (task #23710), and + Comment or a row opens the document comments' panel, pointed at the goal, in the page's detail pane. A team with an agent session and a goal are made through the board API;
// the tab opens the panel, a comment goes up on the whole goal with a picture picked through the composer's real file input (stored by the goal-images route, named by the comment), the thread shows it with its
// picture, Resolve and Reopen work, the tab's count follows, and it is all still there after a reload; a phone's width does not scroll sideways. The comment is stored under the goal's key and is not an artifact's.
// Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const path = require('node:path');
const { sqliteText, sqliteExec } = require('./helpers/sqlite.js');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const DATA = process.env.CORAL_TEST_DATA_DIR || '';
// The first comment anyone writes on a computer makes its comment identity, a row in user_settings (artifact_comments_owner_id). This suite is often that first writer on a shared server: when the row was
// not there at the start it is removed at the end, so the suite leaves the server as it found it whoever runs it (the runner does the same after each suite; this does not depend on it, #13341).
const OWNER_KEY = 'artifact_comments_owner_id';
const ownerRowExists = () => { try { return sqliteText(path.join(DATA, 'sessions.db'), `SELECT 1 FROM user_settings WHERE key = '${OWNER_KEY}';`).trim() !== ''; } catch { return null; } };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const hadOwnerRow = DATA ? ownerRowExists() : null; // null: not readable here, nothing to restore
    const B = 'gcm-' + Date.now().toString(36);
    const SID = 'b1b2c3d4-0000-4000-8000-' + Date.now().toString(16).padStart(12, '0').slice(-12);
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await load('/');
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator', session_name: 'claude-' + SID })).status < 300);
        const made = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Ship the importer', outcome: 'Imports run nightly', done_when: 'Ten nights green' });
        assert.equal(made.status, 201, JSON.stringify(made));
        const G = made.body.id || (made.body.goal && made.body.goal.id);
        assert.ok(G, JSON.stringify(made.body));
        const KEY = `goal:${B}:${G}`;

        console.log('1. The goal page has a Comments tab: the shared rows\' toolbar with + Comment, and the goal\'s own words when it has none');
        await load(`/team/${B}/goals/${G}`);
        await waitFor(`!!document.querySelector('#team-panel-goals #goal-tab-comments')`, 'the Comments tab', 15000);
        assert.deepEqual(await ev(`[...document.querySelectorAll('#team-panel-goals .goal-tabs .goal-tab-label')].map(n => n.textContent)`), ['Tasks', 'Artifacts', 'Comments']);
        await ev(`document.querySelector('#team-panel-goals #goal-tab-comments').click(); true`);
        await waitFor(`!!document.querySelector('#team-panel-goals .goal-comments-host .goal-comment-new:not([disabled])') && /No comments yet/.test(document.querySelector('#team-panel-goals .goal-comments-host').textContent)`, 'the comment button', 15000);
        assert.equal(await ev(`document.querySelector('#team-panel-goals .goal-comment-new').getAttribute('aria-label')`), 'Comment on this goal');
        console.log('   ✓');

        console.log('2. A comment with a picture: the real route stores it, Send names it, the thread shows it');
        await ev(`document.querySelector('#team-panel-goals .goal-comment-new').click(); true`);
        await waitFor(`!document.querySelector('#team-panel-goals .goal-detail-pane').hidden && !!document.querySelector('#team-panel-goals .goal-detail-pane .ac-composer .ac-input')`, 'the pane with the composer open on the goal', 8000);
        assert.equal(await ev(`document.getElementById('detail-pane-title')?.textContent`), 'Comment on this goal', 'the pane says what it is for');
        await ev(`(() => { const bytes = Uint8Array.from(atob(${JSON.stringify(PNG)}), c => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([bytes], 'sketch.png', { type: 'image/png' })); const i = document.querySelector('#team-panel-goals .goal-detail-pane .ac-composer .ac-picker input'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-detail-pane .ac-composer .ac-thumb-img').length === 1 && document.querySelectorAll('#team-panel-goals .goal-detail-pane .ac-composer .ac-thumb-uploading').length === 0`, 'the stored thumbnail', 8000);
        assert.equal(await ev(`document.querySelectorAll('#team-panel-goals .goal-detail-pane .ac-composer .ac-thumb-failed').length`), 0, 'the goal pictures route took it');
        await ev(`(() => { const t = document.querySelector('#team-panel-goals .goal-detail-pane .ac-composer .ac-input'); t.value = 'Please also cover the retries.'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await ev(`document.querySelector('#team-panel-goals .goal-detail-pane .ac-composer .ac-send').click(); true`);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-detail-pane .goal-comments .ac-card').length === 1`, 'the thread', 8000);
        assert.match(await ev(`document.querySelector('#team-panel-goals .goal-detail-pane .goal-comments .ac-card').textContent`), /Please also cover the retries\./);
        assert.match(await ev(`document.querySelector('#team-panel-goals .goal-detail-pane .goal-comments .ac-quote').textContent`), /This goal/);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-detail-pane .goal-comments .ac-pic-img').length === 1 && [...document.querySelectorAll('#team-panel-goals .goal-detail-pane .goal-comments .ac-pic-img')].every(i => i.complete && i.naturalWidth > 0)`, 'the picture drawn', 8000);
        assert.equal((await ev(`document.querySelector('#team-panel-goals #goal-tab-comments .goal-tab-count').textContent`)).trim(), '1');
        const listed = await api('GET', `/api/artifacts/${KEY}/comments`);
        assert.equal(listed.status, 200, JSON.stringify(listed));
        assert.equal(listed.body.comments.length, 1);
        assert.equal(listed.body.comments[0].board, B, 'the goal\'s team');
        assert.equal(listed.body.comments[0].images.length, 1);
        console.log('   ✓');

        console.log('3. Resolve and Reopen, the count, and a reload');
        // the card is on screen: wait for the button the next line presses (#15567: a click on a card whose Resolve was not drawn yet threw 'null.click')
        await waitFor(`!!document.querySelector('#team-panel-goals .goal-detail-pane .goal-comments .ac-resolve')`, 'the Resolve button on the thread', 8000);
        await ev(`document.querySelector('#team-panel-goals .goal-detail-pane .goal-comments .ac-resolve').click(); true`);
        await waitFor(`(document.querySelector('#team-panel-goals #goal-tab-comments .goal-tab-count').textContent || '').trim() === '0'`, 'the count down to 0', 8000);
        await ev(`document.querySelector('#team-panel-goals .goal-detail-pane .goal-comments .ac-showresolved').click(); true`);
        await waitFor(`!!document.querySelector('#team-panel-goals .goal-detail-pane .goal-comments .ac-card.ac-resolved')`, 'the resolved thread', 8000);
        await ev(`document.querySelector('#team-panel-goals .goal-detail-pane .goal-comments .ac-resolve').click(); true`);
        await waitFor(`(document.querySelector('#team-panel-goals #goal-tab-comments .goal-tab-count').textContent || '').trim() === '1'`, 'reopened: the count is 1', 8000);
        await load(`/team/${B}/goals/${G}`);
        await waitFor(`!!document.querySelector('#team-panel-goals #goal-tab-comments')`, 'the goal page\'s Comments tab after the reload (a slow runner clicked before it was drawn: null.click, #18903)', 15000);
        await ev(`document.querySelector('#team-panel-goals #goal-tab-comments').click(); true`);
        // the tab lists the thread as one shared row (task #23710): the comment's first line, its author as the agent, No replies, Open, and its time; the row opens the thread in the pane
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-comments-host .ir-row.goal-comment-row').length === 1`, 'the thread\'s row after a reload', 15000);
        const row = await ev(`(() => { const r = document.querySelector('#team-panel-goals .goal-comment-row'); return { title: r.querySelector('.ir-name').textContent, kind: r.querySelector('.ir-kind').getAttribute('aria-label'), context: /No replies/.test(r.querySelector('.ir-context')?.textContent || '') ? 'No replies' : r.querySelector('.ir-context')?.textContent, status: r.querySelector('.ir-status').textContent, time: !!r.querySelector('time.ir-time'), agent: !!r.querySelector('.ir-agent') }; })()`);
        assert.deepEqual(row, { title: 'Please also cover the retries.', kind: 'Comment', context: 'No replies', status: 'Open', time: true, agent: true }, 'the thread\'s row: ' + JSON.stringify(row));
        assert.equal(await ev(`document.querySelector('#team-panel-goals .goal-comments-bar .filter-menu [data-filter="open"]')?.getAttribute('aria-label')`), 'Open 1', /* the Show menu's choice since task #24554 */ 'the toolbar counts the open thread');
        await ev(`document.querySelector('#team-panel-goals .goal-comment-row .ir-name').click(); true`);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-detail-pane .goal-comments .ac-card').length === 1`, 'the thread after a reload, opened from its row', 15000);
        assert.equal(await ev(`document.querySelector('#team-panel-goals .goal-comment-row').getAttribute('aria-current')`), 'true', 'the row whose thread is open is current');
        // #12262: nothing remembered (the Comments choice is stored only by a toggle, and a goal's panel has none), a goal with an open comment opens its panel on a computer: the goal page keeps its own default, not the file viewer's closed one
        assert.equal(await ev(`localStorage.getItem('coral-artifact-comments-open')`), null, 'nothing is remembered');
        assert.deepEqual(await ev(`(() => { const p = document.querySelector('#team-panel-goals .goal-detail-pane .goal-comments .ac-panel'); return { open: p.classList.contains('ac-sheet-open'), inert: p.hasAttribute('inert'), wide: p.getBoundingClientRect().width > 100 }; })()`), { open: true, inert: false, wide: true }, 'the goal\'s panel is open when it has an open comment and nothing is remembered');
        console.log('   ✓');

        console.log('4. Not an artifact\'s comment, and nothing leaks through the artifact routes');
        const as = await api('GET', `/api/artifacts/${'a'.repeat(64)}/comments`);
        assert.notEqual(as.status, 200, 'an artifact with no file has no comments to list');
        const bad = await api('GET', `/api/artifacts/goal:${B}:999999/comments`);
        assert.equal(bad.status, 404, 'a goal that is not there');
        console.log('   ✓');

        console.log('5. A phone: the tab and the thread, nothing scrolls sideways');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await load(`/team/${B}/goals/${G}`);
        await waitFor(`!!document.querySelector('#team-panel-goals #goal-tab-comments')`, 'the tab on a phone', 15000);
        await ev(`document.querySelector('#team-panel-goals #goal-tab-comments').click(); true`);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-comment-row').length === 1`, 'the thread\'s row on a phone', 15000);
        assert.equal(await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, 'no sideways scroll with the rows');
        await ev(`document.querySelector('#team-panel-goals .goal-comment-row .ir-name').click(); true`);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-detail-pane .goal-comments .ac-card').length === 1`, 'the thread on a phone, in the pane over the list', 15000);
        assert.equal(await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, 'no sideways scroll');
        assert.equal(await ev(`(() => { const p = document.querySelector('#team-panel-goals .goal-detail-pane .goal-comments > .ac-panel'); return getComputedStyle(p).position === 'static' && getComputedStyle(p).transform === 'none'; })()`), true, 'the panel is in the pane, not a bottom sheet');
        console.log('   ✓');
        console.log('6. An agent whose name hides a character: the row and the pane title write it out (task #23792)');
        assert.ok(DATA, 'the suite writes the agent\'s comment into the isolated server\'s database');
        // the name carries a right-to-left override (U+202E) and the first line a zero-width space (U+200B), written with char() so this file holds neither
        sqliteExec(path.join(DATA, 'sessions.db'), `PRAGMA busy_timeout = 5000; INSERT INTO artifact_comments (artifact_id,board,anchor_json,body,author_issuer,author_subject,author_name,author_kind,created_at,images_json) SELECT artifact_id,board,anchor_json,'Look' || char(8203) || 'here','local','hidden-fixture','Ag' || char(8238) || 'ent','agent','${new Date().toISOString()}','[]' FROM artifact_comments WHERE board = '${B}' LIMIT 1;`);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await load(`/team/${B}/goals/${G}`);
        await waitFor(`!!document.querySelector('#team-panel-goals #goal-tab-comments')`, 'the Comments tab again', 15000);
        await ev(`document.querySelector('#team-panel-goals #goal-tab-comments').click(); true`);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-comment-row').length === 2`, 'the agent\'s thread beside the first', 15000);
        const hidden = await ev(`(() => { const r = [...document.querySelectorAll('#team-panel-goals .goal-comment-row')].find(x => /Look/.test(x.querySelector('.ir-name').textContent)); return { title: r.querySelector('.ir-name').textContent, agent: r.querySelector('.ir-agent')?.textContent || '', context: r.querySelector('.ir-context')?.textContent || '', raw: /[\u200b\u202e]/.test(r.textContent) }; })()`);
        assert.equal(hidden.title, 'Look<U+200B>here', 'the first line writes the hidden character out ' + JSON.stringify(hidden));
        assert.match(hidden.agent + ' ' + hidden.context, /Ag<U\+202E>ent/, 'the author is written out where the row names it ' + JSON.stringify(hidden));
        assert.equal(hidden.raw, false, 'no hidden character is drawn in the row');
        await ev(`[...document.querySelectorAll('#team-panel-goals .goal-comment-row .ir-name')].find(n => /Look/.test(n.textContent)).click(); true`);
        await waitFor(`/Comment by/.test(document.getElementById('detail-pane-title')?.textContent || '')`, 'the agent\'s thread in the pane', 15000);
        assert.equal(await ev(`document.getElementById('detail-pane-title').textContent`), 'Comment by Ag<U+202E>ent', 'the pane title writes the name out');
        console.log('   ✓');
        console.log('PASS goal comments: the tab, a comment with a picture, Resolve and Reopen, the count, a reload, a phone');
    } finally {
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
        if (hadOwnerRow === false && ownerRowExists()) { try { sqliteExec(path.join(DATA, 'sessions.db'), `PRAGMA busy_timeout = 5000; DELETE FROM user_settings WHERE key = '${OWNER_KEY}';`); } catch (e) { console.error('could not put the comment identity setting back: ' + e.message); } }
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
