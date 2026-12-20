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

        // #28200: phone Teams-only has no Computer grouping/header menu.
        // Orchestrator amendment: exercise identity and starts on Computers;
        // every desktop header/menu assertion above remains in force.
        console.log('6. Phone 375 px: Computers names, offline state and launch actions');
        await Emulation.setDeviceMetricsOverride({ width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await installPage();
        await scene(false);
        await ev(`(() => { const prior = window.fetch; const servers = ${JSON.stringify(SERVERS)};
            window.fetch = (url, init) => new URL(typeof url === 'string' ? url : url.url, location.href).pathname === '/api/servers'
                ? Promise.resolve(new Response(JSON.stringify(servers), { status: 200, headers: { 'content-type': 'application/json' } })) : prior(url, init);
            window.switchNavTab('servers'); return true; })()`);
        await waitFor(`!!document.querySelector('#servers-tab-body #server-row-m1')`, 'phone Computers list', 6000);
        for (const server of SERVERS) {
            assert.ok(await ev(`document.querySelector('#servers-tab-body #server-row-${server.id}').textContent.includes(${JSON.stringify(server.label)})`), `phone: computer name ${server.label}`);
        }
        assert.match(await ev(`document.querySelector('#servers-tab-body #server-row-m3').textContent`), /offline|unreachable/i, 'phone: the unavailable computer has a written status');
        const phonePage = async id => {
            await ev(`document.querySelector('#servers-tab-body #server-row-${id}').click(); true`);
            await waitFor(`!!document.querySelector('#servers-tab-body .servers-page[data-id="${id}"] .computer-start-btn')`, 'computer page starts', 6000);
        };
        const phoneBack = async () => {
            await ev(`document.getElementById('servers-back').click(); true`);
            await waitFor(`!document.querySelector('#servers-tab-body .servers-page')`, 'Computers list returns', 6000);
        };
        for (const id of ['m1', 'm2', 'm3']) {
            await phonePage(id);
            const controls = await ev(`(() => { const p = document.querySelector('#servers-tab-body .servers-page');
                return { name: p.querySelector('.servers-page-name').textContent, note: p.querySelector('.computer-start-note')?.textContent || '',
                    actions: [...p.querySelectorAll('.computer-start-btn')].map(b => { const r = b.getBoundingClientRect(), hit = (${TOUCH_AREA})(b); return { kind: b.dataset.computerStart, disabled: b.disabled, aria: b.getAttribute('aria-disabled'), why: b.title, left: r.left, right: r.right, w: hit.w, h: hit.h }; }),
                    overflow: document.documentElement.scrollWidth - innerWidth }; })()`);
            assert.ok(controls.name.includes(SERVERS.find(s => s.id === id).label), 'phone page preserves computer name');
            assert.deepEqual(controls.actions.map(b => b.kind), ['agent', 'team', 'terminal'], 'Computers offers all three starts');
            assert.equal(controls.overflow, 0, 'phone: no horizontal overflow');
            assert.ok(controls.actions.every(b => b.left >= 0 && b.right <= 375 && b.w >= 44 && b.h >= 44), `phone: actions fit and have 44px targets ${JSON.stringify(controls)}`);
            if (id === 'm3') {
                assert.ok(controls.actions.every(b => b.disabled && b.aria === 'true' && /offline/i.test(b.why)), 'offline: all starts disabled with the reason');
                assert.match(controls.note, /offline/i, 'offline reason is written under the starts');
                await ev(`document.querySelector('#servers-tab-body [data-computer-start="team"]').click(); true`);
                assert.equal((await launchState()).launch, false, 'offline click opens nothing');
            } else {
                assert.ok(controls.actions.every(b => !b.disabled), 'online: every start is enabled');
                assert.equal(controls.note, '', 'online: no blocking reason');
                for (const kind of ['agent', 'team', 'terminal']) {
                    await ev(`document.querySelector('#servers-tab-body [data-computer-start="${kind}"]').click(); true`);
                    await waitFor(`!!document.getElementById('launch-modal') && getComputedStyle(document.getElementById('launch-modal')).display !== 'none'`, 'phone launch flow', 5000);
                    assert.equal(await ev(`document.getElementById('launch-server').value`), id, 'phone: chosen computer is selected');
                    assert.ok(await ev(`getComputedStyle(document.getElementById('launch-step-${kind}')).display !== 'none'`), `phone: ${kind} step is shown`);
                    await closeFlows();
                }
            }
            await phoneBack();
        }
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Emulation.clearDeviceMetricsOverride();
        console.log('   ✓ Computers names, offline reason, selection and 44px launch targets');

        console.log('\nAll server menu checks passed');
    } finally {
        await client.close();
    }
})().catch(err => {
    console.error(err);
    process.exit(1);
});
