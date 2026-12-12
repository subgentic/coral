// New team > Launch lands in the team's Orchestrator (task #26026, the Operator: "launching a team goes to the agent tab, probably we want it to go to the orchestrator first"): its own agent page, as after launching one agent,
// with the message box focused on a desktop (not on a phone); the first member when the team has no Orchestrator. The launch is the real one on the isolated server with the mock agent (only the folder is a temp folder).
// 1280 and 390 px.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, openNewTeam, stubModels } = require('./helpers/new_team');
const { fillFirstTask } = require('./helpers/first_task');
const BASE = require('./test_base').BASE;
const { removeBoards, removeTeams } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor);
    const dirs = [0, 1].map(i => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coral-orch-open-' + i + '-')))); // one folder each: a folder with a running team is not launched into again
    const made = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [k, [w, h, mobile]] of [[1280, 800, false], [390, 844, true]].entries()) {
            const dir = dirs[k];
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
            await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify([${JSON.stringify(dir)}])); true`);
            // the launch goes to the real server, in the temp folder; its answer (the real sessions) is what the page gets
            await ev(`(() => { const R = window.fetch; window.__launchBody = null; window.__launchResult = null; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.origin).pathname; if (p === '/api/sessions/launch-team' && String(o.method).toUpperCase() === 'POST') { const b = JSON.parse(o.body); b.working_dir = ${JSON.stringify(dir)}; b.board_name = ${JSON.stringify('orch-open-' + w + '-' + process.pid)}; window.__launchBody = b; return R(u, { ...o, body: JSON.stringify(b) }).then(r => { r.clone().json().then(j => { window.__launchResult = j; }, () => {}); return r; }); } return R(u, o); }; return true; })()`);
            await openNewTeam(ev, waitFor);
            await t.to(2, { template: /^Blank/ });
            await t.click('button', N.addOrch); await settle(250);
            await t.click('button', N.next); await t.step(3); await fillFirstTask(ev); await t.click('button', N.launch);
            await waitFor(`window.__launchBody`, `${w}: the launch request`, 8000);
            made.push(await ev(`window.__launchBody.board_name`));
            // the board is keyed by the id the launch answers with (b-...), not its name: keep both, so the finally removes what the launch made
            await waitFor(`!!(window.__launchResult && window.__launchResult.board_id)`, `${w}: the launch answer`, 15000).catch(() => {});
            made.push(await ev(`window.__launchResult && window.__launchResult.board_id`));
            // the page is the Orchestrator's own: its session is the one selected, the Agents tab's chat is showing, not the team page
            try {
                await waitFor(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'state.js'); const s = m.state.currentSession; const r = window.__launchResult, o = r && (r.agents || []).find(a => a.name === 'Orchestrator'); return !!s && s.type === 'live' && !!o && s.name === o.session_name; })()`, `${w}: the Orchestrator is the selected agent`, 30000);
            } catch (e) { console.error('DIAG', JSON.stringify(await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'state.js'); const s = m.state.currentSession; return { cur: s && { type: s.type, name: s.name }, team: m.state.selectedTeam || null, toasts: [...document.querySelectorAll('.toast, [role=status]')].map(x => x.textContent.trim()).slice(0, 4), launch: !!window.__launchBody, result: window.__launchResult }; })()`))); throw e; }
            assert.equal(await ev(`!!document.getElementById('team-page-title') && document.getElementById('team-page-title').getClientRects().length > 0`), false, `${w}: not the team page`);
            if (!mobile) await waitFor(`document.activeElement && document.activeElement.id === 'command-input'`, `${w}: the message box has the focus`, 8000);
            else assert.notEqual(await ev(`document.activeElement && document.activeElement.id`), 'command-input', `${w}: a phone does not raise the keyboard`);
        }
    } finally {
        try { await removeTeams(ev, made); await removeBoards(ev, made); } catch (e) {} // the teams launch-team made, their agents, then their boards (#5343)
        for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
        try { await client.close(); } catch (e) {}
    }
})().catch(e => { console.error(e); process.exit(1); });
