// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// New team step 2: "Workers run as" and "Orchestrators run as" (task #22822, Operator-approved walk fix 2). Two rows, each a Model and a Mode, each setting exactly the members it names: the built-in Orchestrator
// follows the Orchestrators row, not the Workers row. A member set by hand in Edit member keeps its own and the line under the rows says so. The launch request carries each member's model and mode. A risky Mode asks first. 1280 px, isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, openNewTeam, stubModels } = require('./helpers/new_team');
const { fillFirstTask } = require('./helpers/first_task');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    // the run settings are staged (task #23238): a pick is applied with Apply changes
    const pick = async (id, v) => { const ok = await ev(`(() => { const m = document.getElementById(${JSON.stringify(id)}); if (!m || ![...m.options].some(o => o.value === ${JSON.stringify(v)})) return false; m.value = ${JSON.stringify(v)}; m.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); if (ok) { await ev(`(() => { const b = document.getElementById('team-runs-apply-btn'); if (b && !b.closest('[hidden]')) b.click(); return true; })()`); await waitFor(`document.getElementById('team-runs-apply').hidden === true`, 'the staged run settings applied', 8000); await settle(300); } return ok; };
    const val = id => ev(`document.getElementById(${JSON.stringify(id)}).value`);
    const summary = () => ev(`document.getElementById('team-runs-summary').textContent`);
    const confirmState = () => ev(`(() => { const c = document.getElementById('confirm-modal'); return { open: getComputedStyle(c).display !== 'none', title: document.getElementById('confirm-modal-title').textContent, text: document.getElementById('confirm-modal-message').textContent }; })()`);
    const modeOf = (a, team) => a.permission_mode || ((String((a.flags || []).join(' ')).match(/--permission-mode[ =](\S+)/) || [])[1]) || ((a.flags || []).includes('--dangerously-skip-permissions') ? 'bypassPermissions' : '') || team; // a worker with no Mode of its own takes the team's
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
        await ev(`(() => { const R = window.__qaRealFetch || (window.__qaRealFetch = window.fetch); window.__qa = { launch: [] };
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/sessions/launch-team' && (o.method || 'GET').toUpperCase() === 'POST') { const b = JSON.parse(o.body); window.__qa.launch.push(b); const agents = (b.agents || []).map(a => ({ name: a.name, session_id: 'qa-' + a.name })); return Promise.resolve(new Response(JSON.stringify({ ok: true, board_id: 'qa-board-7${__boardRun}', agents, launched: agents }), { status: 200, headers: { 'content-type': 'application/json' } })); }
                return R(u, o); }; return true; })()`);
        await openNewTeam(ev, waitFor); await settle(300);
        await t.to(2, { template: /Coding/ }); await settle(500);
        const rows = () => ev(`JSON.stringify([...document.querySelectorAll('#team-agents-list .team-agent-row')].map(r => (r.querySelector('.team-agent-role-name')?.textContent || '').trim()))`).then(JSON.parse);
        const roles = await rows(); const workers = roles.filter(r => r !== 'Orchestrator');
        check(roles[0] === 'Orchestrator' && workers.length >= 2, `a template with an Orchestrator and workers: ${JSON.stringify(roles)}`);
        const text = await ev(`window.__na.text(window.__nt.dlg(${N.team}))`);
        check(/Workers/.test(text) && /Orchestrator/.test(text) && !/Everyone runs as/.test(text), `two rows named Workers run as and Orchestrators run as, no Everyone runs as: ${text.slice(0, 300)}`);
        await waitFor(`(() => { const m = document.getElementById('team-set-workers-model'); const o = document.getElementById('team-set-orch-model'); return !!m && !!o && [...m.options].some(x => x.value === 'claude-big') && [...o.options].some(x => x.value === 'claude-big'); })()`, 'model lists on both rows', 6000);
        // each row has a Model and a Mode and sets only its own members
        check(await pick('team-set-workers-model', 'claude-small'), 'Workers run as > Model takes claude-small'); await settle(300);
        check(await pick('team-set-orch-model', 'claude-big'), 'Orchestrators run as > Model takes claude-big'); await settle(300);
        check(await pick('team-set-workers-mode', 'plan'), 'Workers run as > Mode takes Plan'); await settle(300);
        check(await pick('team-set-orch-mode', 'acceptEdits'), 'Orchestrators run as > Mode takes Accept edits'); await settle(300);
        let line = await summary();
        check(/runs? on [^.]*Small/i.test(line) && /Orchestrator runs on [^.]*Big/i.test(line), `the line says who runs on what in plain words: ${line}`);
        check(!/Set the model of 0/.test(await ev(`document.getElementById('team-undo').textContent`)), 'no "Set the model of 0 members" line');
        // a member set by hand keeps its own, and the line says so
        await ev(`(() => { const r = [...document.querySelectorAll('#team-agents-list .team-agent-row')].find(r => (r.querySelector('.team-agent-role-name')?.textContent || '').trim() === ${JSON.stringify(workers[0])}); r.querySelector('.team-agent-edit-btn').click(); return true; })()`);
        await waitFor(`!!window.__nt.dlg(${N.member})`, 'Edit member'); await settle(300);
        await ev(`(() => { const d = window.__nt.dlg(${N.member}); const tl = window.__nt.tablist(d); const tab = tl && [...tl.querySelectorAll('[role=tab]')].find(x => /^Agent$/.test(window.__na.name(x))); if (tab) tab.click(); else { const s = window.__nt.find(d, 'select', ${N.section}); const o = [...s.options].find(o => /^Agent$/.test(o.textContent.trim())); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`); await settle(250);
        check(await t.pick(/^Model$/i, /claude Big|big/i, N.member), 'the member picks claude-big in Edit member');
        await ev(`(() => { const b = window.__nt.find(window.__nt.dlg(${N.member}), 'button', /^Save member$/i); b.click(); return true; })()`); await settle(400);
        await pick('team-set-workers-model', ''); await settle(300);
        line = await summary();
        check(new RegExp(`${workers[0]}: [^.]*Big[^.]*, set by hand`, 'i').test(line), `the member edited by hand says so in the line: ${line}`);
        // a risky Mode asks first, naming the row's members; Cancel puts the choice back
        const before = await val('team-set-orch-mode');
        await ev(`(() => { const m = document.getElementById('team-set-orch-mode'); m.value = 'bypassPermissions'; m.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('team-runs-apply-btn').click(); return true; })()`); await settle(400); // staged, then Apply changes asks (task #23238)
        let c = await confirmState();
        check(c.open && /Bypass permissions for the Orchestrators/.test(c.title), `Bypass on the Orchestrators row asks first: ${JSON.stringify(c)}`);
        check(await val('team-set-orch-mode') === before, 'the box is put back while the question is open');
        await ev(`document.querySelector('#confirm-modal .modal-actions .btn:not(#confirm-modal-yes)').click(); true`); await settle(300);
        check(await val('team-set-orch-mode') === before, `Cancel keeps the Orchestrators' Mode: ${await val('team-set-orch-mode')}`);
        // the launch request carries every member's model and mode
        await t.click('button', N.next); await t.step(3); await fillFirstTask(ev); await t.click('button', N.launch); // Launch team is off until the first-task box has words (task #22821)
        await waitFor(`window.__qa.launch.length === 1`, 'the launch request', 6000);
        const q = await ev(`window.__qa.launch[0]`);
        const teamMode = modeOf({ flags: q.flags }); // the team's flags carry the Workers row's Mode
        const by = Object.fromEntries(q.agents.map(a => [a.name, a]));
        check(by.Orchestrator && by.Orchestrator.model === 'claude-big' && modeOf(by.Orchestrator, teamMode) === 'acceptEdits', `the Orchestrator is saved with claude-big and Accept edits: ${JSON.stringify(by.Orchestrator)}`);
        check(by[workers[0]] && by[workers[0]].model === 'claude-big' && modeOf(by[workers[0]], teamMode) === 'plan', `${workers[0]} (set by hand) keeps claude-big and takes Plan: ${JSON.stringify(by[workers[0]])}`);
        for (const w of workers.slice(1)) check(!by[w].model && modeOf(by[w], teamMode) === 'plan', `${w} follows the Workers row: Default model (it was cleared) and Plan: ${JSON.stringify(by[w])}`);
    } finally { await removeBoards(ev, ["qa-board-7" + __boardRun]); await client.close(); } // the stubbed launch answers board qa-board-7, and the page then really writes the first task's board line there (task #22821's first task): take it away (#4959)
    assert.deepEqual(problems, [], 'Workers run as / Orchestrators run as:\n  ' + problems.join('\n  '));
    console.log('PASS Workers run as and Orchestrators run as: each row sets exactly its members, a member set by hand keeps its own, the request carries each model and mode');
})().catch(e => { console.error(e); process.exit(1); });
