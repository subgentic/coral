// The server row's menu in the agent list (Group by computer, #4185): its kebab sits in the same column, at the same size,
// as the team and folder rows' kebabs (desktop and a 375 px phone), and its menu opens with Launch team, Open folder and
// Launch agent, each opening the launch flow with that server already chosen; a server that cannot launch has them
// disabled with the reason (an unreachable one, Open folder with it; a remote's Open folder is offered when it is online, #27150).
//
// Drives Chrome over CDP (chrome-remote-interface) through agent_view_harness.js; run_cdp_suites.mjs
// finds CDP suites by that name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');

const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');

const NOW = new Date().toISOString();
const SERVERS = [
    { id: 'm1', label: 'studio-mac.local', status: 'online', version: '1.4.6', last_seen: NOW },
    { id: 'm2', label: 'workstation.lan', status: 'online', version: '1.4.6', last_seen: NOW, update: 'required', latest_coral: '1.5.0', coral_version: '1.3.9' },
    { id: 'm3', label: 'Old Laptop', status: 'unreachable', version: '1.3.9', last_seen: '2026-10-01T00:00:00Z', last_error: 'dial tcp: timeout' },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.


    // The harness can serve the first list before the app applies it. Wait
    // on each page before injecting servers so a late list cannot erase them.
    const installPage = async () => {
        await install();
        await coralReady(ev, 'startup', 'liveListLoaded', 'settings');
    };

    // cloud=true: the list is about the machines only. cloud=false: the hub itself is a server too (the Open folder case).
    const scene = (cloud) => ev(`(async () => {
        T.state.hub = true; T.state.cloud = ${cloud};
        T.state.servers = ${JSON.stringify(SERVERS)};
        T.state.liveSessions = []; window.__m.agents = {};
        ${JSON.stringify(SERVERS.map(s => s.id))}.concat(${cloud ? '[]' : "['local']"}).forEach(id => {
            window.__m.add('solo-' + id, 'S', 3, { sleeping: false, server: id });
            window.__m.add('team-' + id, 'T', 3, { sleeping: false, server: id, board_project: 'team-' + id });
        });
        localStorage.setItem('coral-group-by-server', 'true');
        T.render.renderLiveSessions(T.state.liveSessions);
        return true;
    })()`);

    // The kebab of the server, team and folder header under `root`, as boxes.
    const kebabs = (root) => ev(`(() => {
        const box = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 }; };
        const root = document.querySelector(${JSON.stringify(root)});
        const q = sel => box(root.querySelector(sel));
        const agent = inTeam => { const li = [...root.querySelectorAll('li.session-group-item')].find(x => !!x.closest('.board-card-agents') === inTeam), w = li && li.querySelector('.sidebar-kebab-wrapper'), was = w ? w.style.display : ''; if (w) w.style.display = 'block'; /* v19 shows an agent row's kebab on hover only: measure where it sits when shown */ const b = box(li?.querySelector('.sidebar-kebab-btn')); if (w) w.style.display = was; return b; };
        return {
            teamAgent: agent(true), folderAgent: agent(false),
            server: q('li.server-group-header[data-server-group="m1"] .server-group-more-btn'),
            team: q('.desktop-team-tools .group-kebab-btn, .session-group-header.board-card-header .group-kebab-btn'),
            folder: q('.session-group-header:not(.board-card-header) .group-kebab-btn'),
        };
    })()`);

    const closeFlows = () => ev(`(() => { window.hideLaunchModal(); window.hideOpenFolderModal(); document.querySelectorAll('details[data-server-details]').forEach(d => { d.open = false; }); return true; })()`);
    const openMenu = (id) => ev(`(() => { const d = document.querySelector('#live-sessions-list li.server-group-header[data-server-group="${id}"] details[data-server-details]'); d.open = true; return true; })()`);
    const launchState = () => ev(`(() => {
        const shown = id => { const e = document.getElementById(id); return !!e && getComputedStyle(e).display !== 'none'; };
        return { launch: shown('launch-modal'), team: shown('launch-step-team'), agent: shown('launch-step-agent'), chooser: shown('launch-step-chooser'),
            server: document.getElementById('launch-server').value, folder: shown('open-folder-modal') };
    })()`);
    const click = async (id, kind) => {
        await ev(`(() => { document.querySelector('#live-sessions-list li.server-group-header[data-server-group="${id}"] [data-server-launch="${kind}"]').click(); return true; })()`);
        await waitFor(`['launch-modal', 'open-folder-modal'].some(id => { const e = document.getElementById(id); return !!e && getComputedStyle(e).display !== 'none'; })`, 'a launch flow opens', 3000);
    };

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await installPage();
        await ev(`localStorage.clear(); true`);

        console.log('1. Desktop: the server kebab is in the same column as the agent kebabs; team and folder kebabs sit beside their trailing fold chevrons');
        await scene(true);
        await waitFor(`!!document.querySelector('#live-sessions-list .desktop-team-fold')`, 'desktop team row', 5000);
        await ev(`(() => { const b = document.querySelector('#live-sessions-list .desktop-team-fold'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
        let k = await kebabs('#live-sessions-list');
        assert.ok(k.server && k.team && k.folder, `all three kebabs present (${JSON.stringify(k)})`);
        assert.equal(k.server.height, k.team.height, `server vs team kebab height (${JSON.stringify(k)})`);
        assert.equal(k.server.height, k.folder.height, `server vs folder kebab height (${JSON.stringify(k)})`);
        assert.ok(k.team.right < k.server.right && k.folder.right < k.server.right, `desktop team and folder kebabs sit left of their trailing fold chevrons (#26838) (${JSON.stringify(k)})`);
        // A folder agent row's kebab centre aligns with the server kebab; a team agent row sits inside the sidebar.
        const centre = b => (b.left + b.right) / 2;
        assert.ok(Math.abs(centre(k.folderAgent) - centre(k.server)) <= 1, `folderAgent kebab centre ${centre(k.folderAgent)} vs server ${centre(k.server)}`);
        assert.ok(k.teamAgent && k.teamAgent.right <= k.server.right + 12 && k.teamAgent.width >= 24, `teamAgent kebab present inside sidebar (${JSON.stringify(k.teamAgent)} vs server ${JSON.stringify(k.server)})`);
        console.log(`   ✓ server x ${k.server.left} (${k.server.width}x${k.server.height}), team ${k.team.left} (${k.team.width}x${k.team.height}), folder ${k.folder.left} (${k.folder.width}x${k.folder.height})`);

        console.log('2. The menu opens with one launch row (New agent, New team, Open folder, Open in Computers), then the details');
        await openMenu('m1');
        const menu = await ev(`(() => { const p = document.querySelector('#live-sessions-list li.server-group-header[data-server-group="m1"] .server-switcher-panel');
            return { first: [...p.children].map(c => c.className.split(' ')[0]), actions: [...p.querySelectorAll('[data-server-launch]')].map(b => ({ kind: b.dataset.serverLaunch, label: b.firstChild.textContent.trim(), disabled: b.disabled })), row: [...p.querySelector('.server-launch-actions').children].map(b => b.textContent.trim()), hint: (p.querySelector('.server-launch-hint') || {}).textContent || '', collapse: [...p.querySelectorAll('button')].some(b => /^(Collapse|Expand)$/.test(b.textContent.trim())), hasDetails: !!p.querySelector('.server-details-list') }; })()`);
        assert.equal(menu.first[0], 'server-launch-actions', `the launch actions come first (${menu.first})`);
        assert.deepEqual(menu.actions.map(a => a.label), ['New agent', 'New team', 'Open folder']);
        assert.deepEqual(menu.actions.map(a => a.kind), ['agent', 'team', 'folder']);
        assert.deepEqual(menu.row, ['New agent', 'New team', 'Open folder', 'Open in Computers'], 'one row: the launches, Open folder and Open in Computers as its last item');
        assert.equal(menu.hint, '', 'no hint: a remote takes Open folder like this computer (#27150)');
        assert.equal(menu.collapse, false, 'no Collapse button in the menu: the header toggles the group');
        assert.ok(menu.hasDetails, 'the details stay');
        console.log('   ✓ agent, team, Open folder and Open in Computers in one row, no Collapse; details after');

        console.log('3. Launch team and Launch agent open the launch flow with that server chosen');
        await click('m1', 'team');
        let st = await launchState();
        assert.deepEqual([st.launch, st.team, st.chooser, st.server], [true, true, false, 'm1'], `Launch team on m1 (${JSON.stringify(st)})`);
        await closeFlows();
        await openMenu('m2');
        await click('m2', 'agent');
        st = await launchState();
        assert.deepEqual([st.launch, st.agent, st.chooser, st.server], [true, true, false, 'm2'], `Launch agent on m2 (${JSON.stringify(st)})`);
        assert.equal(await ev(`document.querySelector('li.server-group-header[data-server-group="m2"] details').open`), false, 'the menu closes when an action is chosen');
        await closeFlows();
        console.log('   ✓ team on m1, agent on m2: the dropdown shows the chosen server, past the chooser');

        console.log('4. A server that cannot launch has the launches disabled and the reason said once; a click does nothing');
        await openMenu('m3');
        const off = await ev(`[...document.querySelectorAll('#live-sessions-list li.server-group-header[data-server-group="m3"] [data-server-launch]')].map(b => ({ kind: b.dataset.serverLaunch, disabled: b.disabled, aria: b.getAttribute('aria-disabled'), why: b.getAttribute('title') || '' }))`);
        assert.equal(off.length, 3); // New agent, New team and Open folder
        assert.ok(off.every(o => o.disabled && o.aria === 'true' && /unavailable \(offline\)/.test(o.why)), `all three disabled, with the reason (${JSON.stringify(off)})`);
        assert.match(await ev(`document.querySelector('#live-sessions-list li.server-group-header[data-server-group="m3"] .server-launch-note').textContent`), /unavailable \(offline\)/, 'the reason is said once under the row');
        assert.equal(await ev(`document.querySelector('#live-sessions-list li.server-group-header[data-server-group="m3"] .server-open-btn').disabled`), false, 'Open in Computers still works for an offline server');
        await ev(`document.querySelector('#live-sessions-list li.server-group-header[data-server-group="m3"] [data-server-launch="team"]').click(); true`);
        st = await launchState();
        assert.equal(st.launch, false, 'nothing opened');
        // Open folder is offered for an online remote (its pins live on that computer, #27150), and not usable for the offline one.
        await closeFlows();
        await openMenu('m1');
        assert.equal(await ev(`document.querySelector('#live-sessions-list li.server-group-header[data-server-group="m1"] [data-server-launch="folder"]').disabled`), false, 'Open folder on an online remote');
        assert.equal(await ev(`document.querySelector('#live-sessions-list li.server-group-header[data-server-group="m3"] [data-server-launch="folder"]').disabled`), true, 'and off on an offline one');
        await closeFlows();
        console.log('   ✓ offline server: its launches and Open folder disabled, the reason once; Open folder on an online remote');

        console.log('5. The hub itself: Open folder opens the folder dialog; Launch team preselects it');
        await scene(false);
        await openMenu('local');
        const lf = await ev(`document.querySelector('#live-sessions-list li.server-group-header[data-server-group="local"] [data-server-launch="folder"]').disabled`);
        assert.equal(lf, false, 'Open folder is enabled on the hub');
        await click('local', 'folder');
        st = await launchState();
        assert.equal(st.folder, true, `the Open folder dialog is shown (${JSON.stringify(st)})`);
        await closeFlows();
        await openMenu('local');
        await click('local', 'team');
        st = await launchState();
        assert.deepEqual([st.launch, st.team, st.server], [true, true, 'local'], `Launch team on the hub (${JSON.stringify(st)})`);
        await closeFlows();
        console.log('   ✓ folder dialog and team form, hub chosen');

        console.log('6. Phone 375 px: the same column and size, 44 px, the menu fits');
        await Emulation.setDeviceMetricsOverride({ width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        await Emulation.setEmitTouchEventsForMouse({ enabled: true, configuration: 'mobile' });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await installPage();
        await scene(true);
        await ev(`(async () => { const mob = await import((window.__coralStatic || '/static/') + 'mobile.js'); mob.syncMobileAgentList(); return true; })()`);
        await waitFor(`!!document.querySelector('#mobile-agent-list li.server-group-header')`, 'phone server header', 3000);
        k = await kebabs('#mobile-agent-list');
        assert.ok(k.server && k.team && k.folder, `phone: all three kebabs present (${JSON.stringify(k)})`);
        assert.deepEqual([k.server.right, k.server.width, k.server.height], [k.team.right, k.team.width, k.team.height], `phone: server vs team kebab (${JSON.stringify(k)})`);
        assert.deepEqual([k.server.right, k.server.width, k.server.height], [k.folder.right, k.folder.width, k.folder.height], `phone: server vs folder kebab (${JSON.stringify(k)})`);
        // a phone's agent row is a card whose kebab is at its lower right (#11096): only the group headers' menus (server, team, folder) share a column
        for (const a of ['teamAgent', 'folderAgent']) assert.ok(k[a].right <= 390 && k[a].width >= 24, `phone: ${a} kebab is on the screen inside its card (${JSON.stringify(k)})`);
        for (const a of ['team', 'folder']) assert.ok(Math.abs((k[a].left + k[a].right) / 2 - (k.server.left + k.server.right) / 2) <= 1, `phone: ${a} kebab in the column (${JSON.stringify(k)})`);
        // what a finger hits: the server kebab is a 24 px box with a 44 px ::after (#9332)
        const hit = await ev(`(() => { const a = (${TOUCH_AREA})(document.querySelector('#mobile-agent-list li.server-group-header[data-server-group="m1"] .server-group-more-btn')); return { w: Math.round(a.w), h: Math.round(a.h), after: a.after }; })()`);
        assert.ok(hit.w >= 44 && hit.h >= 44, `phone: a 44 px hit area (${JSON.stringify(hit)})`);
        const fit = await ev(`(() => {
            document.querySelector('#mobile-agent-list li.server-group-header[data-server-group="m1"] details').open = true;
            const p = document.querySelector('#mobile-agent-list li.server-group-header[data-server-group="m1"] .server-switcher-panel').getBoundingClientRect();
            const btns = [...document.querySelectorAll('#mobile-agent-list li.server-group-header[data-server-group="m1"] [data-server-launch]')].map(b => Math.round(b.getBoundingClientRect().height));
            return { left: p.left, right: p.right, vw: innerWidth, btns, overflow: document.documentElement.scrollWidth - innerWidth };
        })()`);
        assert.ok(fit.left >= 0 && fit.right <= fit.vw, `phone: the menu is on screen (${JSON.stringify(fit)})`);
        assert.ok(fit.btns.length === 3 && fit.btns.every(h => h >= 44), `phone: each action is 44 px tall (${fit.btns})`);
        assert.equal(fit.overflow, 0, 'phone: no horizontal overflow');
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Emulation.clearDeviceMetricsOverride();
        console.log(`   ✓ kebabs ${k.server.width} x ${k.server.height} px in one column; menu on screen; actions ${fit.btns.join('/')} px`);

        console.log('\nAll server menu checks passed');
    } finally {
        await client.close();
    }
})().catch(err => {
    console.error(err);
    process.exit(1);
});
