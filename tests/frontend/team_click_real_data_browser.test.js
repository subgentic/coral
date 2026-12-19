// Task #27878 (the Operator, rc1 on real data): a click on a team opened the wrong agent or none. Two causes, both reproduced here with real-shaped data.
// 1. A real team gives the board's can-peek flag (board_is_orchestrator) to more than one agent, so "the first flagged agent" was DevOps, not the Orchestrator: the lead is the agent titled Orchestrator.
// 2. A live-update redraw between mousedown and mouseup replaces the row, so the click never fires ("sometimes it does"): a mouse acts on pointerdown. Also: the empty space right of the name on the header line is part of the button.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs, coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-status-folded');` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => {
            await import((window.__coralStatic || '/static/') + 'status_groups.js');
            window.__m.agents = {};
            window.__opened = [];
            window.selectLiveSession = async (name, type, sid, server) => { const s = T.state.liveSessions.find(x => x.name === name); window.__opened.push(s.display_name + '@' + (server || 'local')); T.state.currentSession = { ...s, type: 'live' }; };
            // Real shapes: DevOps and Release Prep carry the can-peek flag too and sit first; the Orchestrator may be asleep, custom-named (title only) or on a second computer.
            const teams = {
                'coral-go-team': [['DevOps Engineer', { board_is_orchestrator: true, board_job_title: 'DevOps Engineer' }], ['Orchestrator', { board_is_orchestrator: true, board_job_title: 'Orchestrator' }], ['Reviewer', { board_is_orchestrator: false, board_job_title: 'Reviewer' }]],
                'night-team': [['Release Prep', { board_is_orchestrator: true, board_job_title: 'Release Prep' }], ['Night Lead', { board_is_orchestrator: true, board_job_title: 'Orchestrator', sleeping: true }], ['Worker', { board_is_orchestrator: false, board_job_title: 'Worker' }]],
                'coral-hub': [['Hub Dev', { board_is_orchestrator: true, board_job_title: 'Hub Dev' }], ['Maya', { board_is_orchestrator: true, board_job_title: 'Orchestrator', server: 'epoch' }], ['Hub QA', { board_is_orchestrator: false, board_job_title: 'QA', server: 'epoch' }]],
            };
            let n = 0; const titles = {};
            for (const [t, agents] of Object.entries(teams)) for (const [name, f] of agents) titles[name] = f.board_job_title, window.__m.add('t' + (n++), name[0], 3, { sleeping: false, display_name: name, board_project: t, ...f, ...(t === 'coral-hub' ? { server: 'epoch' } : {}) });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-sonnet-5-5', summary: 'x', server: a.server, board_job_title: titles[a.display_name] }));
            const dev = T.state.liveSessions.find(s => s.display_name === 'DevOps Engineer'); T.state.settings.pinned_agents = JSON.stringify([{ team: dev.board_project, id: dev.session_id }]);
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true;
        })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length >= 2 && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, 'the teams', 6000);
        const teamKeys = await ev(`[...document.querySelectorAll('.desktop-team-toggle')].map(b => b.dataset.team)`);
        const HUB = teamKeys.find(k => k.includes('coral-hub'));
        const mouse = async (x, y, type) => client.Input.dispatchMouseEvent({ type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
        const where = (key, sel) => ev(`(() => { const row = [...document.querySelectorAll('.desktop-team-row')].find(r => r.querySelector('.desktop-team-toggle').dataset.team === ${JSON.stringify(key)}), e = row.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2, right: r.right }; })()`);
        const redraw = tag => ev(`(async () => { T.state.liveSessions = T.state.liveSessions.map(s => ({ ...s, summary: ${JSON.stringify(tag)} })); T.render.renderLiveSessions(T.state.liveSessions); await ${framesJs(2)}; return true; })()`);
        const clickAt = async ({ x, y }, between) => { await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y }); await mouse(x, y, 'mousePressed'); if (between) await between(); await mouse(x, y, 'mouseReleased'); };
        const last = () => ev(`window.__opened[window.__opened.length - 1]`);

        // 1. The lead is the agent titled Orchestrator, whatever the flags, pin and row order say; asleep and a second computer included.
        const expect = { 'coral-go-team': 'Orchestrator@local', 'night-team': 'Night Lead@local' };
        for (const key of teamKeys) {
            const want = expect[key] || (key.includes('coral-hub') ? 'Maya@epoch' : null);
            await clickAt(await where(key, '.desktop-team-toggle strong'));
            await waitFor(`window.__opened.length > 0 && window.__opened[window.__opened.length - 1].endsWith(${JSON.stringify(want.split('@')[1])})`, 'a click on ' + key, 4000);
            assert.equal(await last(), want, 'the name opens the Orchestrator by title in ' + key);
        }
        // Pin and unpin DevOps: the same agent opens.
        for (const pins of ['[]', 'dev']) {
            await ev(`(() => { const dev = T.state.liveSessions.find(s => s.display_name === 'DevOps Engineer'); T.state.settings.pinned_agents = ${pins === 'dev' ? "JSON.stringify([{ team: dev.board_project, id: dev.session_id }])" : "'[]'"}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await ev(framesJs(2));
            const n = await ev(`window.__opened.length`);
            await clickAt(await where('coral-go-team', '.desktop-team-toggle strong'));
            await waitFor(`window.__opened.length === ${n + 1}`, 'a click with pins ' + pins, 4000);
            assert.equal(await last(), 'Orchestrator@local', 'the same agent opens with pins ' + pins);
        }
        // Everything on the header line that is not the open-page icon, the menu or the chevron opens it: the name, the empty space right of the name, the status line.
        for (const [what, sel, atRight] of [['the name', '.desktop-team-toggle strong', false], ['the empty space right of the name', '.desktop-team-toggle', true], ['the status line', '.desktop-team-pulse-line', false]]) {
            const n = await ev(`window.__opened.length`);
            const w = await where('night-team', sel);
            await clickAt(atRight ? { x: w.right - 6, y: w.y } : w);
            await waitFor(`window.__opened.length === ${n + 1}`, 'a click on ' + what, 4000);
            assert.equal(await last(), 'Night Lead@local', what + ' opens the Orchestrator');
        }
        assert.equal(await ev(`!!document.querySelector('.desktop-team-agents')`), false, 'and no click expanded a team');

        // 2. A redraw between mousedown and mouseup does not lose the click.
        let before = await ev(`window.__opened.length`);
        await clickAt(await where(HUB, '.desktop-team-toggle strong'), () => redraw('between'));
        await waitFor(`window.__opened.length > ${before}`, 'a click with a redraw between press and release', 4000);
        assert.equal(await last(), 'Maya@epoch', 'the click survives a redraw that replaces the row');
        assert.equal(await ev(`window.__opened.length`), before + 1, 'and opens once, not twice (the click after the press is skipped)');

        // 3. Busy list, throttled CPU: from an agent in team A, click team B twenty times, alternating; every click switches.
        await client.Emulation.setCPUThrottlingRate({ rate: 4 });
        for (let i = 0; i < 20; i++) {
            const key = i % 2 ? 'coral-go-team' : HUB, want = i % 2 ? 'Orchestrator@local' : 'Maya@epoch', n = await ev(`window.__opened.length`);
            await clickAt(await where(key, '.desktop-team-toggle strong'), i % 3 === 0 ? () => redraw('busy ' + i) : null);
            await waitFor(`window.__opened.length > ${n}`, 'click ' + i + ' on ' + key, 6000);
            assert.equal(await last(), want, 'click ' + i + ' switched to ' + key + "'s Orchestrator");
            await redraw('after ' + i);
        }
        await client.Emulation.setCPUThrottlingRate({ rate: 1 });
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
