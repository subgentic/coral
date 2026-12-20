// The agent list's group cards (group_cards.js, #8354: the module had no suite of its own): what a team's card, a workflow's and a folder's draw, the order the cards and the agents inside them go in,
// the actions each card's menu offers (their data-on-click names and the group they act on), and the two actions a person takes on the card itself: the header folds it and the kebab opens its menu.
// The list is drawn the way the dashboard draws it, from state.liveSessions (a team with an Orchestrator and one agent, a sleeping team, a workflow with a run and one without, two standalone folders), in team-first
// and in folder-first mode. 1280 px, isolated dev server; run_cdp_suites.mjs finds it by name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const S = (id, name, extra) => ({ session_id: id, name, agent_type: 'claude', working_directory: '/tmp/proj', sleeping: false, ...extra });
// the sleeping team's agent is listed first: with no saved order the awake team must still come before it
const SESSIONS = [
    S('b-one', 'bee-1', { board_project: 'abacus', display_name: 'Sleeper', sleeping: true, working_directory: '/tmp/abacus' }),
    S('a-dev', 'dev-1', { board_project: 'alpha', display_name: 'Frontend Dev', working_directory: '/tmp/alpha' }),
    S('a-orc', 'orc-1', { board_project: 'alpha', display_name: 'Orchestrator', working_directory: '/tmp/alpha' }),
    S('w-1', 'wf-1', { workflow_name: 'Nightly', workflow_run_id: 7, display_name: 'Builder', working_directory: '/tmp/wf' }),
    S('w-2', 'wf-2', { workflow_name: 'Weekly', display_name: 'Reporter', working_directory: '/tmp/wf2' }),
    S('f-1', 'folder-a', { display_name: 'Solo One', working_directory: '/tmp/folder-a' }),
    S('f-2', 'folder-a', { display_name: 'Solo Two', working_directory: '/tmp/folder-a' }),
    S('f-3', 'folder-b', { display_name: 'Solo Three', working_directory: '/tmp/folder-b' }),
// a standalone agent's folder group is named by its session's name (sessionFolderKey), its directory is where the menu's actions start agents
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // phone Agents view renders group_cards.js team cards and flat folders (#27886)
    const results = [];
    const run = async (name, fn) => { try { await fn(); results.push([name, null]); console.log('   ok   ' + name); } catch (e) { results.push([name, e]); console.log('   FAIL ' + name + ': ' + String(e.message).slice(0, 400)); } };
    // a card's header text, its menu's actions as "action:group-or-board:dir", and its agents' names in order
    const CARD = `(li => ({ cls: li.className, head: (li.querySelector('.group-name-line') || {}).textContent.replace(/\\s+/g, ' ').trim(), count: (li.querySelector('.session-group-count') || {}).textContent || null,
        actions: [...li.querySelectorAll(':scope > .board-card-header .sidebar-kebab-menu button[data-on-click]')].map(b => [b.dataset.onClick, b.dataset.board || b.dataset.group || b.dataset.runId || '', b.dataset.dir || b.dataset.mode || ''].filter(Boolean).join(':')),
        labels: [...li.querySelectorAll(':scope > .board-card-header .sidebar-kebab-menu button[data-on-click]')].map(b => b.textContent.replace(/\\s+/g, ' ').trim()),
        agents: [...li.querySelectorAll('.board-card-agents > li .session-name, .board-card-agents > li [data-session-name]')].map(e => e.textContent.trim()) }))`;
    const TEAM_CARD = `(li => ({ cls:li.className, head:li.querySelector('.desktop-team-head strong').textContent,
        actions:[...li.querySelectorAll('.desktop-team-line1 .sidebar-kebab-menu button[data-on-click]')].map(b=>[b.dataset.onClick,b.dataset.board||b.dataset.team||b.dataset.group||'',b.dataset.dir||b.dataset.mode||''].filter(Boolean).join(':')),
        labels:[...li.querySelectorAll('.desktop-team-line1 .sidebar-kebab-menu button[data-on-click]')].map(b=>b.textContent.replace(/\\s+/g,' ').trim()) }))`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { localStorage.removeItem('coral_collapsed_groups'); localStorage.removeItem('coral-group-by-team'); localStorage.removeItem('coral-teams-show-all'); window.switchNavTab('agents'); window._coralSetLiveSessions(${JSON.stringify(SESSIONS)}); return true; })()`);
        await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-row').length >= 1 && document.querySelectorAll('#live-sessions-list li.session-wf-card').length === 2`, 'desktop teams and workflow cards', 10000);
        await run('desktop Teams: renders Teams, asleep fold, workflow cards and Projects folders (#27886)', async () => {
            const teams = await ev(`[...document.querySelectorAll('#live-sessions-list .desktop-team-row .desktop-team-head strong')].map(e => e.textContent.trim())`);
            assert.deepEqual(teams, ['alpha'], JSON.stringify(teams));
            await waitFor(`!!document.querySelector('#live-sessions-list li.teams-asleep-row button')`, 'desktop asleep team row', 8000);
            assert.equal(await ev(`document.querySelector('#live-sessions-list li.teams-asleep-row button').textContent.trim()`), '1 asleep team');
            const [a, b] = await ev(`[...document.querySelectorAll('#live-sessions-list li.session-wf-card')].map(li => (${CARD})(li))`);
            assert.ok(a.actions.includes('wf-run-open:7') && a.actions.includes('group-kill:wf:Nightly'), JSON.stringify(a.actions));
            assert.deepEqual(b.actions, ['group-kill:wf:Weekly'], 'desktop workflow with no run has no View Run: ' + JSON.stringify(b.actions));
            const folders = await ev(`[...document.querySelectorAll('#live-sessions-list > li.session-group-header[data-group-name]')].map(li => [li.dataset.groupName, (li.querySelector('.session-group-count') || {}).textContent])`);
            assert.deepEqual(folders, [['folder-a', '2'], ['folder-b', '1']], JSON.stringify(folders));
        });

        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { localStorage.removeItem('coral_collapsed_groups'); localStorage.removeItem('coral-group-by-team'); localStorage.removeItem('coral-teams-show-all'); window.switchNavTab('agents'); window._coralSetLiveSessions(${JSON.stringify(SESSIONS)}); window.syncMobileAgentList?.(); return true; })()`);
        await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row').length >= 1 && document.querySelectorAll('#mobile-session-list .session-wf-card').length===2`, 'shared Teams and workflow cards', 10000);

        const L = '#mobile-session-list ';
        await run('team first: the teams come first, an all-sleeping team behind the Asleep row (task #26576), then the workflows, then the folders', async () => {
            const order = await ev(`[...document.querySelectorAll('${L}li.desktop-team-row, ${L}li.session-wf-card, ${L}li.session-group-header[data-group-name]')].filter(li => !li.closest('.board-card-agents')).map(li => li.dataset.groupName || li.querySelector('.desktop-team-fold')?.dataset.team || li.querySelector('.board-card-header').dataset.groupName)`);
            assert.deepEqual(order, ['alpha', 'wf:Nightly', 'wf:Weekly', 'folder-a', 'folder-b'], JSON.stringify(order));
            await waitFor(`!!document.querySelector('${L}li.teams-asleep-row button')`, 'the Asleep row (the module loads, then the list is drawn again)', 8000);
            assert.equal(await ev(`document.querySelector('${L}li.teams-asleep-row button').textContent.trim()`), '1 asleep team');
            await ev(`document.querySelector('${L}li.teams-asleep-row button').click(); true`); // one click opens it: the sleeping team follows the active one
            await waitFor(`document.querySelectorAll('${L}li.desktop-team-row').length === 2`, 'the Asleep group opens', 5000);
        });
        await run('a team card: its name, the team menu in its order, the Orchestrator first among its agents', async () => {
            const c = await ev(`(${TEAM_CARD})(document.querySelector('${L}li.desktop-team-row'))`);
            await ev(`document.querySelector('${L}li.desktop-team-row .desktop-team-fold').click();true`);
            assert.equal(c.head.replace(/\s*\d+$/, ''), 'alpha', JSON.stringify(c));
            assert.deepEqual(c.actions.map(a => a.split(':')[0]), ['desktop-team-page', 'team-working-mode', 'team-add-agent', 'team-sleep', 'team-reset', 'team-save', 'team-menu-more', 'team-availability', 'team-add-terminal', 'team-distill', 'team-share', 'team-accent', 'team-tokens', 'group-move', 'group-move', 'team-kill', 'team-sleep', 'team-delete'], JSON.stringify(c.actions));
            assert.ok(c.actions.includes('team-add-agent:alpha:/tmp/alpha') && c.actions.includes('team-sleep:alpha:sleep') && c.actions.at(-2) === 'team-sleep:alpha:archive' /* Archive team just above Remove team (task #22387) */ && c.actions.includes('group-move:alpha:up') && c.actions.includes('group-move:alpha:down'), 'each action names the team it acts on: ' + JSON.stringify(c.actions));
            assert.ok(c.labels.includes('Sleep team') && !c.labels.includes('Wake team'), 'an awake team offers Sleep team: ' + c.labels);
            const names = await ev(`[...document.querySelector('${L}li.desktop-team-row').querySelectorAll('.board-card-agents > li.session-group-item')].map(li => li.getAttribute('aria-label'))`);
            assert.deepEqual(names, ['Orchestrator, Idle', 'Frontend Dev, Idle'], 'the Orchestrator is the first row: ' + JSON.stringify(names));
            assert.equal(await ev(`(() => { const h = document.querySelector('${L}li.desktop-team-row .desktop-team-toggle'); return [h.dataset.onClick, h.dataset.team, h.getAttribute('aria-label').split(',')[0]].join('|'); })()`), 'desktop-team-open|alpha|Open alpha', "the team's name opens the team");
        });
        await run('a sleeping team: wakes instead of sleeps, is marked sleeping, and says so on its header', async () => {
            const c = await ev(`(${TEAM_CARD})(document.querySelectorAll('${L}li.desktop-team-row')[1])`);
            assert.match(c.cls, /is-asleep/); assert.ok(c.labels.includes('Wake team') && c.actions.includes('team-sleep:abacus:wake'), JSON.stringify([c.labels, c.actions]));
            assert.equal(await ev(`document.querySelectorAll('${L}li.desktop-team-row')[1].classList.contains('is-asleep')`),true,'the sleeping team is marked asleep');
            assert.equal(await ev(`document.querySelectorAll('${L}li.desktop-team-row')[0].classList.contains('is-asleep')`),false,'the awake team is not marked asleep');
        });
        await run('a workflow card: its own look, View Run only when it has a run, Stop all for its group', async () => {
            const [a, b] = await ev(`[...document.querySelectorAll('${L}li.session-wf-card')].map(li => (${CARD})(li))`);
            assert.ok(a.actions.includes('wf-run-open:7') && a.actions.includes('group-kill:wf:Nightly'), JSON.stringify(a.actions));
            assert.deepEqual(b.actions, ['group-kill:wf:Weekly'], 'a workflow with no run has no View Run: ' + JSON.stringify(b.actions));
            assert.ok(/Nightly/.test(a.head) && /Weekly/.test(b.head), JSON.stringify([a.head, b.head]));
        });
        await run('a folder group: a count of its agents, the folder menu, each action on its own folder and server', async () => {
            const heads = await ev(`[...document.querySelectorAll('${L}li.session-group-header[data-group-name]')].filter(li => !li.closest('.board-card-agents')).map(li => ({ g: li.dataset.groupName, count: (li.querySelector('.session-group-count') || {}).textContent, actions: [...li.querySelectorAll('.sidebar-kebab-menu button[data-on-click]')].map(b => b.dataset.onClick + ':' + (b.dataset.dir && b.dataset.onClick !== 'group-move' ? b.dataset.dir : b.dataset.group || b.dataset.dir || '')), copy: (li.querySelector('.folder-copy-btn') || {}).dataset ? li.querySelector('.folder-copy-btn').dataset.dir : null }))`);
            const a = heads.find(h => h.g === 'folder-a'), b = heads.find(h => h.g === 'folder-b');
            assert.equal(a.count, '2'); assert.equal(b.count, '1');
            assert.deepEqual(a.actions.map(x => x.split(':')[0]), ['folder-launch-default', 'folder-add-agent', 'folder-add-terminal', ...a.actions.map(x => x.split(':')[0]).filter(x => /pin/.test(x)), 'folder-tag', 'group-move', 'group-move', 'group-kill'], JSON.stringify(a.actions));
            assert.ok(a.actions.includes('folder-launch-default:/tmp/folder-a') && a.actions.includes('group-kill:folder-a'), JSON.stringify(a.actions));
            assert.equal(a.copy, '/tmp/folder-a', 'Copy path copies the folder');
            assert.equal(await ev(`(document.querySelector('${L}li.session-group-header[data-group-name="folder-a"] [data-on-click="folder-add-terminal"] .menu-item-hint') || {}).textContent || ''`), 'Opens a shell in this folder', 'the folder menu\'s Add Terminal has its one-line hint, as Add Agent has (#10164)');
        });
        await run('the header folds a card and a second click opens it again; the fold is kept', async () => {
            const hdr = `document.querySelector('${L}li.desktop-team-row .desktop-team-fold')`;
            assert.equal(await ev(`${hdr}.getAttribute('aria-expanded')`), 'true');
            await ev(`${hdr}.click(); true`); await waitFor(`!document.querySelector('${L}li.desktop-team-row .desktop-team-agents')`, 'the team folded');
            assert.equal(await ev(`${hdr}.getAttribute('aria-expanded')`), 'false'); assert.equal(await ev(`${hdr}.getAttribute('aria-label')`), 'Expand alpha');
            await ev(`window._coralSetLiveSessions(${JSON.stringify(SESSIONS)});true`);
            assert.equal(await ev(`${hdr}.getAttribute('aria-expanded')`),'false','the fold is remembered across list redraw');
            await ev(`${hdr}.click(); true`); await waitFor(`!!document.querySelector('${L}li.desktop-team-row .desktop-team-agents')`, 'the team open again');
            assert.equal(await ev(`${hdr}.getAttribute('aria-expanded')`), 'true');
            const f = `document.querySelector('${L}li.session-group-header[data-group-name="folder-b"]')`;
            await ev(`${f}.click(); true`); await waitFor(`document.querySelector('${L}li.session-group-header[data-group-name="folder-b"]').getAttribute('aria-expanded') === 'false'`, 'the folder folded');
            assert.equal(await ev(`document.querySelectorAll('${L}li[data-session-id="f-3"]').length`), 0, "a folded folder draws none of its agents");
            await ev(`document.querySelector('${L}li.session-group-header[data-group-name="folder-b"]').click(); true`); await waitFor(`document.querySelector('${L}li.session-group-header[data-group-name="folder-b"]').getAttribute('aria-expanded') === 'true'`, 'the folder open again');
            assert.equal(await ev(`document.querySelectorAll('${L}li[data-session-id="f-3"]').length`), 1, 'and an open one draws them');
        });
        await run('the kebab opens the team menu and names it for the team; it does not fold the card', async () => {
            const btn = `document.querySelector('${L}li.desktop-team-row .group-kebab-btn')`;
            assert.equal(await ev(`${btn}.getAttribute('aria-expanded')`), 'false'); assert.match(await ev(`${btn}.getAttribute('aria-label')`), /Team actions for alpha/);
            await ev(`${btn}.click(); true`); await waitFor(`${btn}.getAttribute('aria-expanded') === 'true'`, 'the menu open');
            assert.equal(await ev(`getComputedStyle(document.getElementById(${btn}.getAttribute('aria-controls'))).display !== 'none'`), true, 'the menu is shown');
            assert.equal(await ev(`document.querySelector('${L}li.desktop-team-row .desktop-team-fold').getAttribute('aria-expanded')`), 'true', 'the card stayed open');
            await ev(`document.body.click(); true`);
        });
        await run('the team menu shows the six a person uses and keeps the rest under More (#10549): Team settings, Add Agent, Sleep team, Reset team (clear context, near the top: #15373), Save as template, Stop agents (the danger group is last, after More, #10282), and Delete team (#10318); More opens the rest and the menu stays open', async () => {
            const btn = `document.querySelector('${L}li.desktop-team-row .group-kebab-btn')`;
            await ev(`${btn}.click(); true`); await waitFor(`${btn}.getAttribute('aria-expanded') === 'true'`, 'the menu open');
            const shown = () => ev(`[...document.getElementById(${btn}.getAttribute('aria-controls')).querySelectorAll('.overflow-menu-item')].filter(b => b.getClientRects().length).map(b => { const c = b.cloneNode(true); c.querySelectorAll('.material-icons, svg').forEach(i => i.remove()); return c.textContent.replace(/\\s+/g, ' ').trim(); })`);
            const six = ['Open team page', 'Team settings', 'Add Agent', 'Sleep team', 'Reset team (clear context)', 'Save as template', 'More', 'Stop agents', 'Archive team', 'Remove team']; // the six, More, then the last group (#10282): Stop agents, Archive team just above Remove team (task #22387, the Operator; #10318, #15378)
            assert.deepEqual(await shown(), six, 'six and More: ' + JSON.stringify(await shown()));
            const last = await ev(`(() => { const m = document.getElementById(${btn}.getAttribute('aria-controls')), q = sel => m.querySelector(sel), st = b => { const c = getComputedStyle(b); return { gap: c.marginTop, line: c.borderTopStyle + ' ' + c.borderTopWidth, color: c.color }; }, a = q('[data-mode="archive"]'), stop = q('[data-on-click="team-kill"], .overflow-menu-blocked'), rm = q('[data-on-click="team-delete"]') || [...m.querySelectorAll('.overflow-menu-blocked')].pop();
                return { archive: st(a), remove: st(rm), stop: st(stop), apart: Math.round(a.getBoundingClientRect().top - stop.getBoundingClientRect().bottom), below: Math.round(rm.getBoundingClientRect().top - a.getBoundingClientRect().bottom) }; })()`);
            assert.ok(last.archive.gap === '12px' && last.archive.line === 'solid 1px' && last.apart >= 12 && last.below >= 12 && last.remove.gap === '12px', 'Archive team, Stop agents and Remove team are apart, a line between each (#15957): ' + JSON.stringify(last));
            assert.equal(await ev(`document.getElementById(${btn}.getAttribute('aria-controls')).querySelector('[data-mode="archive"]').classList.contains('menu-item-danger')`), false, 'Archive team is not marked as a danger item: nothing is deleted');
            const more = `document.querySelector('${L}li.desktop-team-row [data-on-click="team-menu-more"]')`;
            assert.equal(await ev(`${more}.getAttribute('aria-expanded')`), 'false', 'More starts closed');
            await ev(`${more}.click(); true`);
            assert.equal(await ev(`${more}.getAttribute('aria-expanded')`), 'true', 'More says it is open');
            assert.equal(await ev(`${btn}.getAttribute('aria-expanded')`), 'true', 'the menu stays open');
            const after = await shown();
            for (const w of ['Team view', 'Add Terminal', 'Distill Knowledge', 'Share Team', 'Set Color', 'Token Usage', 'Move Up', 'Move Down']) assert.ok(after.some(x => x.startsWith(w)), `${w} is under More: ` + JSON.stringify(after));
            await ev(`${more}.click(); true`);
            assert.deepEqual(await shown(), six, 'More closes again');
            await ev(`document.body.click(); true`);
        });
        await run('saved grouping off retains Teams, workflows and standalone Projects', async () => {
            await ev(`localStorage.setItem('coral-group-by-team','false');window._coralSetLiveSessions(${JSON.stringify(SESSIONS)});true`);
            await waitFor(`document.querySelectorAll('${L}li.desktop-team-row').length===2`, 'both shared teams survive saved preference');
            const heads=await ev(`[...document.querySelectorAll('${L}li.session-group-header[data-group-name]')].filter(li=>!li.closest('.board-card-agents')).map(li=>[li.dataset.groupName,li.querySelector('.session-group-count').textContent])`);
            assert.deepEqual(heads,[['folder-a','2'],['folder-b','1']], 'Projects contains standalone folders only');
            assert.equal(await ev(`document.querySelectorAll('${L}li.session-wf-card').length`),2,'both workflow cards remain');
            assert.equal(await ev(`document.querySelectorAll('${L}li.session-group-header li.desktop-team-row').length`),0,'Teams are never nested inside Projects folders');
            assert.equal(await ev(`document.querySelectorAll('${L}li[data-session-id="f-1"],${L}li[data-session-id="f-2"]').length`),2,'folder retains both standalone agents');
        });
    } finally { await client.close(); }
    const failed = results.filter(([, e]) => e);
    if (failed.length) { console.log(`\n${failed.length} of ${results.length} FAILED`); process.exit(1); }
    console.log(`PASS group_cards: ${results.length} checks`);
})().catch(e => { console.error(e.message || e); process.exit(1); });
