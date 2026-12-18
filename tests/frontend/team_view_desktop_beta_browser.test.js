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
            // M1: the view switch is over the list, outside Group and filter, Teams first; it shows which view is on.
            const sw = await ev(`(() => { const c = document.querySelector('.desktop-team-choice'), list = document.querySelector('#live-sessions-list'); if (!c) return null; return { inPanel: !!c.closest('#display-panel'), shown: !!c.getClientRects().length, above: c.getBoundingClientRect().bottom <= list.getBoundingClientRect().top + 1, order: [...c.querySelectorAll('button')].map(b => b.textContent.trim()), pressed: c.querySelector('[aria-pressed="true"]')?.textContent.trim(), h: Math.round(c.querySelector('button').getBoundingClientRect().height) }; })()`);
            assert.ok(sw, `${at}: a view switch`);
            assert.deepEqual([sw.inPanel, sw.shown, sw.above], [false, true, true], `${at}: the switch shows over the list, not in Group and filter ` + JSON.stringify(sw));
            assert.deepEqual(sw.order, ['Teams', 'Agents'], `${at}: Teams first, as on the phone`);
            assert.equal(sw.pressed, 'Teams', `${at}: the Teams view is the pressed one`);
            assert.ok(sw.h >= 24, `${at}: the buttons are 24 px targets or more (${sw.h})`);
            // M2: a cut team name and a cut agent name have the full name as a tooltip.
            const names = await ev(`(() => { const team = [...document.querySelectorAll('.desktop-team-head strong')].find(s => s.textContent === '${LONG_TEAM}'), agent = [...document.querySelectorAll('.desktop-team-agents .session-label-name')].find(s => /^Principal/.test(s.textContent)); return { team: team && [team.title, team.scrollWidth > team.clientWidth], agent: agent && [agent.title, (h => h.scrollWidth > h.clientWidth)(agent.querySelector('.sln-head') || agent)] }; })()`);
            assert.deepEqual(names.team, [LONG_TEAM, true], `${at}: the cut team name has its full name as a tooltip ` + JSON.stringify(names));
            assert.deepEqual(names.agent, [LONG_AGENT, true], `${at}: the cut agent name has its full name as a tooltip ` + JSON.stringify(names));
            // M5: a Solo heading parts the last team from the folders, as the phone's SOLO · N does.
            const solo = await ev(`(() => { const h = document.querySelector('#live-sessions-list > .desktop-solo-section'); if (!h) return null; const items = [...document.querySelectorAll('#live-sessions-list > li')], at = items.indexOf(h), lastTeam = items.map(i => i.classList.contains('desktop-team-row')).lastIndexOf(true), folder = items.findIndex(i => i.classList.contains('session-group-header')); return { text: h.textContent.trim(), shown: getComputedStyle(h.querySelector('strong')).textTransform, after: at > lastTeam, before: folder < 0 || at < folder }; })()`);
            assert.ok(solo, `${at}: a Solo heading`);
            assert.deepEqual(solo, { text: 'Solo · 1', shown: 'uppercase', after: true, before: true }, `${at}: Solo · 1 sits between the teams and the folder ` + JSON.stringify(solo));
            if (theme === 'dark') { await ev(`document.querySelector('#live-sessions-list > .desktop-solo-section').scrollIntoView({ block: 'center' }); true`); await ev(framesJs(2)); await shot('team-view-desktop-solo-1280'); await ev(`document.querySelector('#live-sessions-list').closest('.sidebar-section-body, .sidebar-section').scrollTop = 0; document.querySelector('.desktop-team-row').scrollIntoView({ block: 'start' }); true`); await ev(framesJs(2)); }
            // M6: the Sleeping heading is a square hairline like On a task / No task, with no box under the mouse; each heading names its team.
            const heads = await ev(`[...document.querySelectorAll('.desktop-team-row')].find(r => /atlas-team/.test(r.textContent)).querySelectorAll('.desktop-team-agents :is(.status-sub, .status-head)').length`);
            assert.ok(heads >= 2, `${at}: atlas-team has its headings (${heads})`);
            const sleep = await ev(`(() => { const s = document.querySelector('.desktop-team-agents .sleeping-summary-row'), c = getComputedStyle(s), other = getComputedStyle(document.querySelector('.desktop-team-agents .status-sub:not(.sleeping-summary-row)')); return { radius: c.borderRadius, top: c.borderTopWidth + ' ' + c.borderTopStyle, otherTop: other.borderTopWidth + ' ' + other.borderTopStyle, sides: [c.borderLeftWidth, c.borderRightWidth, c.borderBottomWidth] }; })()`);
            assert.deepEqual([sleep.radius, sleep.top, sleep.sides], ['0px', sleep.otherTop, ['0px', '0px', '0px']], `${at}: Sleeping is a square hairline like the other headings ` + JSON.stringify(sleep));
            const labels = await ev(`[...document.querySelectorAll('.desktop-team-agents .status-head-toggle')].map(b => b.getAttribute('aria-label'))`);
            assert.ok(labels.includes('On a task 1 in atlas-team') && labels.includes('No task 3 in atlas-team') && labels.includes('Sleeping 2 in atlas-team'), `${at}: each heading names its team ` + JSON.stringify(labels));
            if (theme === 'dark') { // under the mouse the Sleeping heading gets no rounded box
                const { x, y } = await ev(`(() => { const r = document.querySelector('.desktop-team-agents .sleeping-summary-row').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y }); await ev(framesJs(2));
                const hov = await ev(`(() => { const c = getComputedStyle(document.querySelector('.desktop-team-agents .sleeping-summary-row')); return [c.backgroundColor, c.borderRadius]; })()`);
                assert.deepEqual(hov, ['rgba(0, 0, 0, 0)', '0px'], `${at}: no box under the mouse ` + JSON.stringify(hov));
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 500 });
            }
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
        // The fixes stay in the Teams view (Operator: a UI ask is not widened to other views): in the Agents view a row has no name tooltip and a heading does not name its team.
        await ev(`document.querySelector('.desktop-team-choice [data-desktop-view="agents"]').click(); true`);
        await waitFor(`!document.querySelector('.desktop-team-row') && [...document.querySelectorAll('#live-sessions-list .session-label-name')].some(n => /Backend Dev/.test(n.textContent)) && !!document.querySelector('#live-sessions-list .status-sub .status-head-toggle')`, 'the Agents view with its team groups and their headings', 6000);
        const plain = await ev(`({ rows: document.querySelectorAll('#live-sessions-list .session-label-name').length, titled: [...document.querySelectorAll('#live-sessions-list .session-label-name[title]')].map(n => n.title), heads: document.querySelectorAll('#live-sessions-list .status-sub .status-head-toggle').length, named: [...document.querySelectorAll('#live-sessions-list .status-sub .status-head-toggle[aria-label]')].map(b => b.getAttribute('aria-label')) })`);
        assert.ok(plain.rows > 0 && plain.heads > 0, 'Agents view: rows and headings to check ' + JSON.stringify(plain));
        assert.deepEqual(plain.titled, [], 'Agents view: no name tooltip on its rows');
        assert.deepEqual(plain.named, [], 'Agents view: its On a task / No task headings do not name a team');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
