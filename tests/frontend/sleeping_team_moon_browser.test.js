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
            await (await import(st + 'import_once.js')).importOnce('./active_teams.js'); // the show-all setting is read by the lazy active_teams.js; the first draw before it arrives leaves asleep teams out (#26652), so wait for it as the list does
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
                if (!mobile) { // the desktop sidebar is the Teams list (task #27886): it has no moon; an all-asleep team is a row marked is-asleep, with no emoji in its header
                    const d = await ev(`(() => { const r = [...document.querySelectorAll('.desktop-team-row')].find(x => x.querySelector('[data-team="team-b"]')); const l = r?.querySelector(':scope > .desktop-team-line'); return { found: !!r, asleep: !!r?.classList.contains('is-asleep'), text: l?.textContent || '' }; })()`);
                    assert.ok(d.found && d.asleep, `${w}px ${theme}: the all-asleep team is an is-asleep row in the Teams list: ${JSON.stringify(d)}`);
                    assert.ok(!/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(d.text), `${w}px ${theme}: no emoji text in a sleeping team's header: ${JSON.stringify(d)}`);
                    continue;
                }
                const m = await ev(`(() => {
                    const head = n => document.querySelector('[data-group-name="' + n + '"]')?.closest('.session-board-card, li') || document.querySelector('[data-group-name="' + n + '"]');
                    const sleep = head('team-b'), awake = head('team-a');
                    const line = e => e && e.querySelector('.group-name-line');
                    const moon = line(sleep)?.querySelector('.agent-icon');
                    const name = line(sleep)?.querySelector('.group-name-text');
                    const count = line(awake)?.querySelector('.session-group-count');
                    const mr = moon?.getBoundingClientRect();
                    return { text: line(sleep)?.textContent || '', hasMoon: !!moon, label: moon?.getAttribute('title'), role: moon?.getAttribute('role'),
                        moonColor: moon && getComputedStyle(moon).color, muted: count && getComputedStyle(count).color, countText: count?.textContent.trim(), sleepCount: [...(line(sleep)?.querySelectorAll('.session-group-count') || [])].some(c => getComputedStyle(c).display !== 'none'),
                        moonH: mr?.height, nameH: name?.getBoundingClientRect().height, fs: parseFloat(getComputedStyle(document.documentElement).fontSize) };
                })()`);
                if (process.env.CORAL_SCREENSHOT_DIR) { // evidence only: the two team headers, cropped
                    const r = await ev(`(() => { const a = document.querySelector('[data-group-name="team-a"]').getBoundingClientRect(), b = document.querySelector('[data-group-name="team-b"]').getBoundingClientRect(); const x = Math.max(0, Math.min(a.left, b.left) - 8), y = Math.max(0, a.top - 8); return { x, y, w: Math.min(innerWidth - x, Math.max(a.width, b.width) + 16), h: Math.max(a.bottom, b.bottom) - y + 8 }; })()`);
                    require('fs').writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/${process.env.CORAL_SHOT_TAG || 'after'}-${w}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 2 } })).data, 'base64'));
                }
                if (process.env.CORAL_SHOT_TAG === 'before') continue; // evidence of the old build: the shot only
                const tag = `${w}px ${theme}: ${JSON.stringify(m)}`;
                assert.ok(m.hasMoon, `a sleeping team's header has the moon icon: ${tag}`);
                assert.ok(!/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(m.text), `no emoji text in a sleeping team's header: ${tag}`);
                assert.ok(m.label === 'Team is sleeping' && m.role === 'img', `the moon is an image named Team is sleeping: ${tag}`);
                assert.equal(m.moonColor, m.muted, `the moon is the muted text colour, the same as a count: ${tag}`);
                assert.ok(m.moonH <= 13, `the moon is about 12 px, not as tall as the name: ${tag}`);
                assert.ok(!m.sleepCount, `a sleeping team shows no count: ${tag}`);
                assert.ok(m.countText && /^\d+$/.test(m.countText), `an awake team keeps its count: ${tag}`);
            }
        }
        console.log('PASS a sleeping team header: a small grey moon, no emoji, no count; an awake team keeps its count');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
