// task #22909 (Operator, 2026-11-30: "the moon is too bright. just make it smaller and grey", "a sleeping team also doesn't need to show 0"): a sleeping team's sidebar header is its name and a small grey moon drawn
// in the muted text colour, with no emoji (a screen reader read it as "crescent moon") and no count; an awake team keeps its count. Drives Chrome over CDP.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const S = (n, o = {}) => ({ name: 'n-' + n, session_id: '0000000' + n + '-0000-4000-8000-00000000000' + n, agent_type: 'claude', server: 'local', status: 'working', summary: 'Task ' + n, display_name: 'Agent ' + n,
    working_directory: '/repo/x', branch: 'main', staleness_seconds: 5, ...o });
const SESSIONS = [
    S(1, { board_project: 'team-a', working_directory: '/repo/a', display_name: 'Lead' }),
    S(2, { board_project: 'team-a', working_directory: '/repo/a', sleeping: true, display_name: 'Sleeper' }),
    S(3, { board_project: 'team-a', working_directory: '/repo/a', waiting_for_input: true, display_name: 'Waiting' }),
    S(4, { board_project: 'team-b', working_directory: '/repo/b', sleeping: true }),
    S(5, { board_project: 'team-b', working_directory: '/repo/b', sleeping: true }),
    S(6, { workflow_name: 'build-flow', workflow_run_id: 7 }),
    S(7, { workflow_name: 'build-flow', workflow_run_id: 7, status: 'idle' }),
    S(8, { working_directory: '/repo/x' }),
    S(9, { working_directory: '/repo/x', sleeping: true, display_name: 'Folder sleeper' }),
    S(10, { working_directory: '/repo/y', agent_type: 'terminal', display_name: 'term' }),
    S(11, { working_directory: '/repo/y', archived: true, display_name: 'Archived one' }),
    S(12, { working_directory: '/repo/z', display_name: 'Elsewhere', server: 's1' }),
    S(13, { board_project: 'team-c', working_directory: '/repo/c', display_name: 'Remote lead', server: 's1' }),
    S(14, { working_directory: '/repo/z', display_name: 'Stale remote', server: 's2', staleness_seconds: 4000 }),
];

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const open = async (w, mobile) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
        };
        const render = (settings, filter) => ev(`(async () => {
            const st = window.__coralStatic || '/static/';
            const ws = await import(st + 'websocket.js'); const render = await import(st + 'render.js'); const { state } = await import(st + 'state.js'); const pf = await import(st + 'pinned_folders.js');
            const filt = await import(st + 'agent_filter.js');
            const { importOnce } = await import(st + 'import_once.js');
            await importOnce('./team_activity.js'); await importOnce('./desktop_teams.js'); await importOnce('./active_teams.js'); // preload shared Teams + activity counts + show-all before rendering (#26652/#28179)
            if (state.coralWs) { state.coralWs.onclose = null; state.coralWs.onmessage = null; try { state.coralWs.close(); } catch {} }
            localStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify(settings)})) localStorage.setItem(k, v);
            const real = window.fetch; window.fetch = (u, o) => String(u).includes('/api/pinned-folders') ? Promise.resolve(new Response(JSON.stringify({ folders: [{ path: '/repo/pinned', name: 'pinned', exists: true }, { path: '/repo/x', name: 'x', exists: true }] }), { status: 200, headers: { 'content-type': 'application/json' } })) : real(u, o);
            await pf.loadPinnedFolders({ render: false }); window.fetch = real;
            filt.setAgentFilter(${JSON.stringify(filter || '')});
            state.settings = {}; // the list reads the server's display settings (show_session_server: unset = chips with 2+ servers); an earlier suite on the same server may have saved one (server_switcher leaves it False), so the fixture pins them
            const hub = ${JSON.stringify(settings.__hub || false)};
            state.hub = hub;
            ws.handleCoralMessage({ type: 'coral_update', servers: hub ? [{ id: 'local', label: 'here', status: 'online' }, { id: 's1', label: 'box-one', status: 'online' }, { id: 's2', label: 'box-two', status: 'unreachable' }] : [{ id: 'local', label: 'here', status: 'online' }], sessions: ${JSON.stringify(SESSIONS)}.filter(s => hub || s.server === 'local') });
            render.flushLiveSessionsRender(); render.renderLiveSessions(state.liveSessions);
            const el = document.getElementById('live-sessions-list') || document.getElementById('mobile-session-list');
            const empty = el && el.querySelector(':scope > .empty-state');
            return render.lastLiveListHtml() + (empty ? '\\n<!--empty: ' + empty.textContent + '-->' : '');
        })()`);
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await open(w, mobile);
            for (const theme of ['dark', 'light']) {
                await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
                // the all-asleep team is behind the Asleep row unless the person opened it (task #26576)
                await render({ 'coral-teams-show-all': 'true' }, '');
                // Both desktop (#27886) and phone (#28179) use the shared Teams list: no moon emoji, no 0 count on an all-asleep team (marked is-asleep), while an awake team keeps its awake count.
                const list = mobile ? '#mobile-session-list' : '#live-sessions-list';
                const d = await ev(`(() => {
                    const row = n => [...document.querySelectorAll('${list} .desktop-team-row')].find(x => x.querySelector('[data-team="' + n + '"]'));
                    const sleep = row('team-b'), awake = row('team-a');
                    const sl = sleep?.querySelector(':scope > .desktop-team-line');
                    const al = awake?.querySelector(':scope > .desktop-team-line');
                    return {
                        found: !!sleep && !!awake,
                        asleep: !!sleep?.classList.contains('is-asleep'),
                        text: sl?.textContent || '',
                        sleepCount: !!sl?.querySelector('.desktop-team-count'),
                        awakeCount: al?.querySelector('.desktop-team-count')?.textContent.trim() || '',
                    };
                })()`);
                assert.ok(d.found && d.asleep, `${w}px ${theme}: the all-asleep team is an is-asleep row in the Teams list: ${JSON.stringify(d)}`);
                assert.ok(!/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(d.text), `${w}px ${theme}: no emoji text in a sleeping team's header: ${JSON.stringify(d)}`);
                assert.equal(d.sleepCount, false, `${w}px ${theme}: a sleeping team shows no count: ${JSON.stringify(d)}`);
                assert.match(d.awakeCount, /^\d+$/, `${w}px ${theme}: an awake team keeps its count: ${JSON.stringify(d)}`);
            }
        }
        console.log('PASS a sleeping team header: shared Teams list marks it is-asleep, no emoji, no count; an awake team keeps its count');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
