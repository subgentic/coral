// Walk small fixes (#22828): step 3 asks for an optional Done when that starts as the first task and reaches the goal; Launch team keeps the person where they started with a toast that opens the team; the goal switch flips from its words.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, openNewTeam, scenarios, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const REQUEST_KEYS = ['board_name', 'working_dir', 'agent_type', 'flags', 'agents', 'board_server', 'worktree', 'base_branch', 'working_mode', 'health_monitor', 'home_folder_ask'];
const AGENT_KEYS = ['name', 'prompt', 'icon', 'capabilities', 'agent_type', 'model', 'thinking', 'flags', 'permission_mode']; // permission_mode is Default only (#10362)

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = scenarios(); const t = T(ev, waitFor);
    const tab = async n => { await ev(`(() => { const d = window.__nt.dlg(${N.team}); const x = [...d.querySelectorAll('[role=tab]')].filter(window.__na.vis).find(e => window.__na.name(e) === ${JSON.stringify(n)}); if (x) { x.click(); return true; } const s = window.__nt.find(d, 'select', ${N.section}); const o = [...s.options].find(o => o.textContent.trim() === ${JSON.stringify(n)}); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await settle(250); };
    const check = (rx, on) => ev(`(() => { const e = window.__nt.find(window.__nt.dlg(${N.team}), 'input', ${rx}); if (!e || e.type !== 'checkbox') return false; if (e.checked !== ${on}) e.click(); return e.checked === ${on}; })()`);
    const install_stub = (putStatus) => ev(`(() => { const R = window.__qaRealFetch || (window.__qaRealFetch = window.fetch); window.__qa = { launch: [], put: [], order: [] };
        window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin); const m = (o.method || 'GET').toUpperCase();
            if (url.pathname === '/api/sessions/launch-team' && m === 'POST') { window.__qa.launch.push(JSON.parse(o.body)); window.__qa.order.push('launch'); const agents = (JSON.parse(o.body).agents || []).map(a => ({ name: a.name, session_id: 'qa-' + a.name })); return Promise.resolve(new Response(JSON.stringify({ ok: true, board_id: 'qa-board-7', agents, launched: agents }), { status: 200, headers: { 'content-type': 'application/json' } })); }
            if (/^\\/api\\/board\\/[^/]+\\/settings$/.test(url.pathname) && m === 'PUT') { window.__qa.put.push({ path: url.pathname, body: JSON.parse(o.body) }); window.__qa.order.push('put'); return Promise.resolve(new Response(JSON.stringify(${putStatus === 200 ? '{ ok: true }' : '{ error: "no" }'}), { status: ${putStatus}, headers: { 'content-type': 'application/json' } })); }
            return R(u, o); }; return true; })()`);
    const fresh = async () => { await ev(`window.hideLaunchModal && window.hideLaunchModal(); true`); await settle(200); await openNewTeam(ev, waitFor); };
    const sent = () => ev(`window.__qa`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
        await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
        await install_stub(200);
        await openNewTeam(ev, waitFor);
        await install_stub(200);
        const boardStub = `(() => { const R = window.fetch; window.__qa.board = []; window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin); const m = (o.method || 'GET').toUpperCase();
                const hit = /^\\/api\\/board\\/[^/]+\\/(goals|tasks|messages)$/.exec(url.pathname);
                if (hit && m === 'POST') { window.__qa.board.push({ kind: hit[1], body: JSON.parse(o.body) }); return Promise.resolve(new Response(JSON.stringify({ id: hit[1] === 'goals' ? 7 : 1 }), { status: 201, headers: { 'Content-Type': 'application/json' } })); }
                return R(u, o); }; return true; })()`;
        const toStep3 = async text => { await install_stub(200); await fresh(); await t.to(2, { template: /^Blank/ }); await t.click('button', N.addOrch); await settle(250); await t.click('button', N.next); await t.step(3); await tab('Start'); await t.type('textarea', /^What should the team work on/i, text, N.team); await ev(boardStub); };

        await S.run('Done when: step 3 asks for it, it starts as the first task, follows it until the person writes their own, and goes to the goal as done_when (#22828 item 4)', async () => {
            await toStep3('Fix the build.');
            const v = () => ev(`document.getElementById('team-done-when') && document.getElementById('team-done-when').value`);
            assert.equal(await v(), 'Fix the build.', 'Done when starts as the first task');
            await t.type('textarea', /^What should the team work on/i, 'Fix the build and the tests.', N.team);
            assert.equal(await v(), 'Fix the build and the tests.', 'it follows the first task until edited');
            await t.type('textarea', /^Done when/i, 'CI is green on main.', N.team);
            await t.type('textarea', /^What should the team work on/i, 'Fix the build and the tests today.', N.team);
            assert.equal(await v(), 'CI is green on main.', 'the person\'s own words are kept');
            await t.click('button', N.launch);
            await waitFor(`window.__qa.board.length >= 3`, 'the goal, the first task and the board line', 8000);
            const goal = (await sent()).board.find(x => x.kind === 'goals');
            assert.equal(goal.body.done_when, 'CI is green on main.', 'the goal carries done_when: ' + JSON.stringify(goal));
        });
        await S.run('Launch team leaves the person where they started with a toast that opens the team; the switch flips from its words (#22828 items 3, 7)', async () => {
            await toStep3('Look at the build.');
            await ev(`document.getElementById('team-save-goal-l').click(); true`);
            assert.equal(await ev(`document.getElementById('team-save-goal').checked`), false, 'a click on the words turned the switch off');
            await ev(`document.getElementById('team-save-goal-l').click(); true`);
            assert.equal(await ev(`document.getElementById('team-save-goal').checked`), true, 'and on again');
            await t.click('button', N.launch);
            await waitFor(`!window.__nt.dlg(${N.team})`, 'the dialog closes', 6000);
            await waitFor(`[...document.querySelectorAll('button')].some(b => /^Open team$/.test(b.textContent.trim()))`, 'the toast has Open team', 8000);
            assert.ok(!(await ev(`(() => { const e = document.getElementById('team-page-title'); return !!e && e.getClientRects().length > 0; })()`)), 'the team page was not opened over where the person was');
            await ev(`[...document.querySelectorAll('button')].find(b => /^Open team$/.test(b.textContent.trim())).click(); true`);
            await waitFor(`(() => { const e = document.getElementById('team-page-title'); return !!e && e.getClientRects().length > 0; })()`, 'Open team opens the team', 8000);
        });

        await removeBoards(ev, ['qa-board-7']); S.finish();
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
