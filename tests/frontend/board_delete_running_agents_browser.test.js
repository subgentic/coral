// A board is not deleted while its agents run (#5043): they would stay live in a sidebar group named with the raw board id. Remove team (#15277) asks, names the agents and what goes and stays, and its button
// is Stop agents and remove: the agents are stopped, then the team is removed, then a toast says so. It is the team page's own team, from any tab (it did nothing on every tab but Messages). The server's 409 (an agent
// this page's list does not show yet) is shown as its message, with the board still open; once nothing runs the remove asks and goes through. Chrome over CDP
// against the isolated dev server, with the harness's mocked live list; the board itself is real.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, settle } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const { alone } = require('./helpers/bundle_files'); // modules merged into one file (task #27434)

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'bdr-' + Date.now().toString(36);
    try {
        await Page.enable();
        // The board's own code (message_board.js) loads lazily, and Remove team's click must wait for it, not be dropped (#18903: a slow Windows runner clicked before the file was in and nothing happened). It is held here, then let go.
        const { Fetch } = client; const held = [];
        await Page.addScriptToEvaluateOnNewDocument({ source: alone('message_board.js') });
        await Fetch.enable({ patterns: [{ urlPattern: '*/message_board.js*', requestStage: 'Request' }] });
        safePaused(client, e => { held.push(e.requestId); });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `window.__qaSeed = [{ name: 'bd-agent', prefix: 'A', n: 2, sleeping: false, board_project: ${JSON.stringify(B)}, session_id: 'bd-agent-id' }];` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        let l = Page.loadEventFired(); await Page.navigate({ url: BASE + '/' }); await l;
        await ev(`fetch('/api/board/${B}/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'qa', as: 'QA Engineer', content: 'a board to delete' }) }).then(r => r.status)`);
        l = Page.loadEventFired(); await Page.navigate({ url: `${BASE}/team/${B}/agents` }); await l; // not the Messages tab: the page's Remove used the last board that tab had loaded (#15277)
        await install();
        await coralReady(ev);
        // The harness detaches the real feed in install(), but the feed's first message (the test server's empty list) can reach the page before that on a slow machine and replace the mocked agent; nothing then
        // brings it back inside the wait below (Windows, ci/v161: "timed out waiting for the running agent in the list", #6529). The list is asked for again, from the mock, so the agent is there however the two raced.
        await ev(`import((window.__coralStatic || '/static/') + 'api.js').then(m => m.loadLiveSessions()).then(() => true)`);
        await waitFor(`!!document.getElementById('mb-delete-btn') && !!document.getElementById('team-page-more') && document.getElementById('team-page-more').getBoundingClientRect().width > 0`, 'the team page and its More menu (Delete sits behind it, #6279; the board page is the team page now, #8129)', 15000);
        await waitFor(`(window.T.state.liveSessions || []).some(s => s.name === 'bd-agent')`, 'the running agent in the list', 15000);
        await ev(`window.__confirm = null; window.__deletes = []; window.__server409 = false;
            window.__kills = []; window.showConfirmModal = (title, msg, cb, _x, opts) => { window.__confirm = { title, msg, cb, label: opts && opts.label }; };
            { const R = window.fetch; window.fetch = (u, o) => { if (o && o.method === 'POST' && /\\/api\\/sessions\\/live\\/team\\/[^/?]+\\/kill$/.test(String(u))) { window.__kills.push(String(u)); return Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })); }
                if (o && o.method === 'DELETE' && /\\/api\\/board\\/[^/?]+$/.test(String(u))) { window.__deletes.push(String(u));
                if (window.__server409) return Promise.resolve(new Response(JSON.stringify({ error: '1 agent is still on this board (Late Agent): kill it or move it first', code: 'board_has_running_agents' }), { status: 409, headers: { 'content-type': 'application/json' } })); }
                return R(u, o); }; }
            true`);
        const toasts = () => ev(`[...document.querySelectorAll('.toast')].map(t => t.textContent)`);
        const clickDelete = () => ev(`document.getElementById('mb-delete-btn').click(); true`);
        const boardListed = () => ev(`fetch('/api/board/projects').then(r => r.json()).then(p => (Array.isArray(p) ? p : p.projects || []).some(x => x.project === ${JSON.stringify(B)}))`);

        console.log('0. Remove team clicked while the board code is still loading is not lost: the dialog comes once it is in');
        await clickDelete();
        for (let i = 0; i < 30 && !held.length; i++) await settle(ev, 100); // the page may not have needed the board's code before this click asks for it (task #27434)
        assert.ok(held.length > 0, 'the board code was asked for and is held');
        await settle(ev, 500); // the click has had its frames: with the code held, nothing can answer it yet
        for (const requestId of held) await Fetch.continueRequest({ requestId }); await Fetch.disable();
        await waitFor(`!!window.__confirm`, 'the dialog after the held file arrives', 10000);
        await ev(`window.__confirm = null; true`);

        console.log('1. An agent is running on the board: Remove team asks in a dialog, names it, says what goes and stays, and sends nothing until it is answered');
        await clickDelete();
        await waitFor(`!!window.__confirm`, 'the dialog', 6000);
        assert.equal(await ev(`window.__confirm.title`), 'Remove team', 'a dialog, not a toast that is gone before it is read (#10139)');
        assert.equal(await ev(`window.__confirm.label`), 'Stop agents and remove', 'its button stops the agents and removes the team');
        assert.match(await ev(`window.__confirm.msg`), /1 agent is running on it: bd-agent\. Stop agents and remove stops them first\.[\s\S]*goals[\s\S]*The agents' chats stay in History[,;] (and )?the files in the team's folder and the logs are not touched\./, 'it names the agent, the way out, what goes and what stays');
        assert.deepEqual(await ev(`window.__kills`), [], 'no agent is stopped before the answer');
        assert.deepEqual(await toasts(), [], 'and no toast beside it');
        assert.deepEqual(await ev(`window.__deletes`), [], 'no DELETE is sent');
        assert.equal(await boardListed(), true);
        console.log('   ✓');

        console.log('2. The agent is asleep: Remove team asks; the server then refuses (an agent the list did not show): its message is shown and the board stays');
        await ev(`document.querySelectorAll('.toast').forEach(t => t.remove()); window.__feed('bd-agent-id', { sleeping: true }); true`);
        await waitFor(`((window.T.state.liveSessions || []).find(s => s.name === 'bd-agent') || {}).sleeping === true`, 'the agent asleep in the list', 6000);
        await ev(`window.__confirm = null; true`);
        await clickDelete();
        assert.equal(await ev(`window.__confirm && window.__confirm.title`), 'Remove team', 'a board with nothing running asks first');
        assert.equal(await ev(`window.__confirm.label`), 'Remove team', 'with its own button');
        assert.deepEqual(await toasts(), [], 'and says nothing else');
        await ev(`window.__server409 = true; window.__confirm.cb(); true`);
        await waitFor(`[...document.querySelectorAll('.toast')].some(t => /1 agent is still on this board \\(Late Agent\\)/.test(t.textContent))`, 'the server\'s message', 6000);
        assert.equal((await ev(`window.__deletes`)).length, 1, 'one DELETE went out');
        assert.equal(await boardListed(), true, 'the board is still there');
        assert.ok(await ev(`!!document.getElementById('mb-delete-btn')`), 'and still open: the page did not leave');
        console.log('   ✓');

        console.log('3. An agent runs again: Stop agents and remove stops it once, then removes the team, and a toast says so');
        await ev(`document.querySelectorAll('.toast').forEach(t => t.remove()); window.__server409 = false; window.__feed('bd-agent-id', { sleeping: false }); true`);
        await waitFor(`((window.T.state.liveSessions || []).find(s => s.name === 'bd-agent') || {}).sleeping === false`, 'the agent running again', 6000);
        await ev(`window.__confirm = null; true`); await clickDelete();
        assert.equal(await ev(`window.__confirm.label`), 'Stop agents and remove');
        await ev(`window.__confirm.cb(); true`);
        await waitFor(`[...document.querySelectorAll('.toast')].some(t => /Removed team/.test(t.textContent))`, 'the toast', 10000);
        assert.equal((await ev(`window.__kills`)).length, 1, 'the team was stopped once, before the delete');
        await waitFor(`!!document.getElementById('team-page-view') && getComputedStyle(document.getElementById('team-page-view')).display === 'none' && !location.pathname.startsWith('/team/')`, 'the page leaving the deleted board (to Agents)', 10000);
        assert.equal(await boardListed(), false, 'the board is gone');
        console.log('   ✓');
    } finally { await removeBoards(ev, [B]); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
