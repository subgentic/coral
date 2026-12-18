// Task #27817 (the v2.1.52 Team view beta report, desktop Medium findings): the Teams/Agents switch sits over the list, Teams first (M1); a cut team or agent name has its full name as a
// tooltip (M2); in the team and sleeping-agent menus Wake has a sun, not Sleep's moon, and every label starts at one edge, uncut (M3); a Solo heading parts the teams from the folders (M5);
// the Sleeping heading is a hairline like On a task / No task, and each heading names its team for a screen reader (M6). 1280, dark and light; isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs, coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const LONG_TEAM = 'platform-observability-and-release-engineering-team', LONG_AGENT = 'Principal Distributed Systems Observability Engineer';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); localStorage.setItem('coral-status-folded', JSON.stringify({ 'w:atlas-team': false })); localStorage.setItem('coral-sleeping-expanded:atlas-team', 'true');` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => {
            await import((window.__coralStatic || '/static/') + 'status_groups.js');
            window.__m.agents = {};
            const entry = window.__m.entry; window.__m.entry = a => ({ ...entry.call(window.__m, a), model: 'claude-sonnet-5-5', working_directory: a.board_project ? undefined : '/work/notes' });
            for (const [name, fields] of [['Orchestrator', { board_project: 'atlas-team', board_is_orchestrator: true }], ['Backend Dev', { board_project: 'atlas-team' }], ['${LONG_AGENT}', { board_project: 'atlas-team' }], ['Frontend Dev', { board_project: 'atlas-team' }], ['QA Engineer', { board_project: 'atlas-team' }], ['Security Reviewer', { board_project: 'atlas-team', sleeping: true }], ['Release Auditor', { board_project: 'atlas-team', sleeping: true }], ['Lead', { board_project: '${LONG_TEAM}', board_is_orchestrator: true }], ['notes', {}]]) window.__m.add(name, name[0], 3, { sleeping: false, display_name: name, ...fields });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), working: a.name === 'Backend Dev', summary: 'Ready', board_task: a.name === 'Backend Dev' ? { id: 1, title: 'Fix the CI flake' } : null }));
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list').closest('.sidebar-section').classList.remove('collapsed'); return true;
        })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 2`, 'two team rows', 6000);
        for (let i = 0; i < 2; i++) { await ev(`(() => { const r = [...document.querySelectorAll('.desktop-team-row')].find(r => !r.querySelector('.desktop-team-agents') && !r.dataset.opened); if (r) { r.dataset.opened = 1; r.querySelector('[data-on-click="desktop-team-open"]').click(); } return true; })()`); await ev(framesJs(3)); }
        await waitFor(`document.querySelectorAll('.desktop-team-agents').length === 2 && [...document.querySelectorAll('.desktop-team-agents .session-label-name')].some(n => /Security/.test(n.textContent))`, 'both teams open, the sleeping agents shown', 6000);
        await ev(framesJs(3));
        const close = async () => { await ev(`(() => { const b = document.querySelector('.sidebar-kebab-btn[aria-expanded="true"]'); if (b) b.click(); return true; })()`); await waitFor(`!document.querySelector('.sidebar-kebab-menu[style*="display: block"]')`, 'the menu closed', 3000); };
        for (const theme of ['dark', 'light']) {
            await setTheme(ev, theme); await ev(framesJs(3));
            const at = `1280 ${theme}`;
            // M2: a cut team name and a cut agent name have the full name as a tooltip.
            const names = await ev(`(() => { const team = [...document.querySelectorAll('.desktop-team-head strong')].find(s => s.textContent === '${LONG_TEAM}'), agent = [...document.querySelectorAll('.desktop-team-agents .session-label-name')].find(s => /^Principal/.test(s.textContent)); return { team: team && [team.title, team.scrollWidth > team.clientWidth], agent: agent && [agent.title, (h => h.scrollWidth > h.clientWidth)(agent.querySelector('.sln-head') || agent)] }; })()`);
            assert.deepEqual(names.team, [LONG_TEAM, true], `${at}: the cut team name has its full name as a tooltip ` + JSON.stringify(names));
            assert.deepEqual(names.agent, [LONG_AGENT, true], `${at}: the cut agent name has its full name as a tooltip ` + JSON.stringify(names));
            // M3: the team menu has Sleep team (a moon) and Wake team (a sun); every label starts at one edge and none is cut.
            await ev(`document.querySelector('.desktop-team-row .group-kebab-btn').click(); true`);
            await waitFor(`!!document.querySelector('.sidebar-kebab-menu[style*="display: block"] [data-mode="wake"]')`, `${at}: the team menu with Sleep team and Wake team`, 4000);
            await ev(framesJs(3));
            const LABELS = `(menu => [...menu.querySelectorAll('.overflow-menu-item')].filter(i => i.getClientRects().length).map(i => { const w = document.createTreeWalker(i, NodeFilter.SHOW_TEXT, { acceptNode: n => n.textContent.trim() && !n.parentElement.closest('svg, .material-icons, .menu-item-hint') ? 1 : 3 }); const t = w.nextNode(), r = document.createRange(); r.selectNodeContents(t); return { text: t.textContent.trim(), left: Math.round(r.getBoundingClientRect().left), cut: i.scrollWidth > i.clientWidth + 1, right: Math.round(i.getBoundingClientRect().right - r.getBoundingClientRect().right) }; }))`;
            const team = await ev(`(() => { const m = document.querySelector('.sidebar-kebab-menu[style*="display: block"]'), icon = mode => m.querySelector('[data-on-click="team-sleep"][data-mode="' + mode + '"] svg')?.innerHTML || ''; return { sleep: icon('sleep'), wake: icon('wake'), items: ${LABELS}(m) }; })()`);
            assert.match(team.sleep, /M12 3a6/, `${at}: Sleep team keeps the moon`);
            assert.ok(/<circle/.test(team.wake) && !/M12 3a6/.test(team.wake), `${at}: Wake team has a sun, not the moon ` + team.wake);
            assert.equal(new Set(team.items.map(i => i.left)).size, 1, `${at}: every team menu label starts at one edge ` + JSON.stringify(team.items.map(i => [i.text, i.left])));
            assert.deepEqual(team.items.filter(i => i.cut).map(i => i.text), [], `${at}: no team menu label is cut`);
            if (theme === 'dark') await shot('team-view-desktop-team-menu-1280');
            await close();
            const sleeper = `[...document.querySelectorAll('.desktop-team-agents .session-group-item')].find(r => /Security Reviewer/.test(r.textContent))`;
            await ev(`${sleeper}.querySelector('.sidebar-kebab-btn').click(); true`);
            await waitFor(`!!document.querySelector('.sidebar-kebab-menu[style*="display: block"] [data-on-click="agent-sleep"][data-mode="wake"]')`, `${at}: the sleeping agent's menu with Wake`, 4000);
            await ev(framesJs(3));
            const agent = await ev(`(() => { const m = document.querySelector('.sidebar-kebab-menu[style*="display: block"]'); return { wake: m.querySelector('[data-on-click="agent-sleep"][data-mode="wake"] svg').innerHTML, items: ${LABELS}(m) }; })()`);
            assert.ok(/<circle/.test(agent.wake) && !/M12 3a6/.test(agent.wake), `${at}: a sleeping agent's Wake has a sun ` + agent.wake);
            assert.deepEqual(agent.items.filter(i => i.cut).map(i => i.text), [], `${at}: no agent menu label is cut`);
            if (theme === 'dark') await shot('team-view-desktop-sleeping-menu-1280');
            await close();
            await shot(`team-view-desktop-${theme}-1280`);
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
