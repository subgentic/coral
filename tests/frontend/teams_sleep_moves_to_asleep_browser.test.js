// Task #26973 (Operator report on v2.1.48 live: "I just slept the team, but it's not moving into the asleep grouping"):
// After Sleep team from the team's ⋯ menu (for both a remote computer team via /api/remote/<srv>/... and a local team),
// the team row must move into the folded asleep-teams row ("1 asleep team" / "N asleep teams") within one redraw,
// without reloading, even when its Orchestrator was selected, a member had sleep_reason='terminal_gone' or board_unread>0,
// or the pointer is over the list (#26951 keepOrder hold). Tested at 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
const BASE = require('./test_base').BASE;

const makeSession = (overrides) => ({
    name: 'agent',
    display_name: 'Agent',
    agent_type: 'claude',
    server: 'local',
    status: 'Idle',
    summary: '',
    model: 'claude-opus-5-5',
    working_directory: '/tmp/work',
    working: false,
    waiting_for_input: false,
    awaiting_user: false,
    not_started: false,
    stuck: false,
    done: false,
    archived: false,
    sleeping: false,
    sleep_reason: null,
    board_unread: 0,
    board_is_orchestrator: false,
    last_message: { role: 'agent', text: 'hi', at: '2026-12-15T12:00:00Z' },
    ...overrides,
});

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    const mouse = (x, y) => client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({
            source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-teams-show-all'); localStorage.removeItem('coral-phone-agents-view');`,
        });

        const baseSessions = () => [
            makeSession({ session_id: 'loc-a-orch', name: 'loc-a-orch', display_name: 'Orchestrator', server: 'local', board_project: 'alpha-local', board_is_orchestrator: true, last_message: { role: 'agent', text: 'a', at: '2026-12-15T12:00:00Z' } }),
            makeSession({ session_id: 'loc-a-dev', name: 'loc-a-dev', display_name: 'Dev', server: 'local', board_project: 'alpha-local', working: true, status: 'Working' }),
            makeSession({ session_id: 'loc-b-orch', name: 'loc-b-orch', display_name: 'Orchestrator', server: 'local', board_project: 'beta-local', board_is_orchestrator: true, last_message: { role: 'agent', text: 'b', at: '2026-12-15T12:05:00Z' } }),
            makeSession({ session_id: 'loc-b-dev', name: 'loc-b-dev', display_name: 'Dev', server: 'local', board_project: 'beta-local', board_unread: 2 }),
            makeSession({ session_id: 'rem-orch', name: 'rem-orch', display_name: 'Orchestrator', server: 'box', board_project: 'enrichment-router', board_is_orchestrator: true, last_message: { role: 'agent', text: 'r', at: '2026-12-15T12:10:00Z' } }),
            makeSession({ session_id: 'rem-gone', name: 'rem-gone', display_name: 'Lead', server: 'box', board_project: 'enrichment-router', sleeping: true, sleep_reason: 'terminal_gone', status: 'Sleeping' }),
            makeSession({ session_id: 'rem-dev', name: 'rem-dev', display_name: 'Reviewer', server: 'box', board_project: 'enrichment-router', board_unread: 3 }),
        ];

        const installSleepStub = `(() => {
            window.__sleepCalls = [];
            const real = window.__realFetch26973 || window.fetch;
            window.__realFetch26973 = real;
            window.fetch = (url, opts = {}) => {
                const u = String(url && url.url || url);
                if ((opts.method || 'GET').toUpperCase() === 'POST' && /\\/api\\/sessions\\/live\\/team\\/[^/]+\\/(sleep|wake)$/.test(u)) {
                    window.__sleepCalls.push(u);
                    const sleeping = u.endsWith('/sleep');
                    return Promise.resolve(new Response(JSON.stringify({ ok: true, sleeping }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                }
                if (u.includes('/api/board/projects')) {
                    const isRemote = u.includes('/api/remote/box/');
                    const boards = isRemote ? ['enrichment-router'] : ['alpha-local', 'beta-local'];
                    return Promise.resolve(new Response(JSON.stringify(boards.map(b => ({ board_id: b }))), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                }
                return real(url, opts);
            };
            return true;
        })()`;

        // ── 1280: Desktop Teams view ──
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(installSleepStub);
        await ev(`(() => {
            localStorage.setItem('coral-desktop-agent-view', 'teams');
            localStorage.removeItem('coral-teams-show-all');
            T.state.hub = true;
            T.state.servers = [{ id: 'box', label: 'Box', status: 'online' }];
            T.state.selectedTeam = null;
            T.state.atWelcome = false;
            T.state.liveSessions = ${JSON.stringify(baseSessions())};
            const remOrch = T.state.liveSessions.find(s => s.session_id === 'rem-orch');
            T.state.currentSession = { ...remOrch, type: 'live' };
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
            return true;
        })()`);
        await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-row').length === 3`, '1280: three awake teams rendered', 6000);
        await ev(framesJs(3));

        const read1280 = () => ev(`(() => ({
            teams: [...document.querySelectorAll('#live-sessions-list .desktop-team-row .desktop-team-toggle')].map(b => b.dataset.team),
            fold: (() => { const b = document.querySelector('#live-sessions-list .teams-asleep-row button'); return b ? { text: b.textContent.trim(), exp: b.getAttribute('aria-expanded') } : null; })(),
        }))()`);

        // Hover over the list (#26951 keepOrder active), open remote team's ⋯ menu, and click Sleep team
        const pt = await ev(`(() => { const r = document.querySelector('#live-sessions-list .desktop-team-row').getBoundingClientRect(); return [Math.round(r.left + 40), Math.round(r.top + 16)]; })()`);
        await mouse(pt[0], pt[1]);
        await ev(`(() => {
            const row = document.querySelector('#live-sessions-list .desktop-team-row:has([data-team="@box/enrichment-router"])');
            row.querySelector('.sidebar-kebab-btn').click();
            row.querySelector('[data-on-click="team-sleep"][data-mode="sleep"]').click();
            return true;
        })()`);
        await waitFor(`(() => { const m = document.getElementById('confirm-modal'); return !!m && getComputedStyle(m).display !== 'none'; })()`, '1280: Sleep team confirm modal opens', 4000);
        await ev(`document.getElementById('confirm-modal-yes').click(); true`);
        await waitFor(`window.__sleepCalls.length >= 1`, '1280: remote Sleep team POST sent', 4000);
        await ev(framesJs(4));

        const calls1 = await ev(`window.__sleepCalls`);
        check(calls1[0] === '/api/remote/box/api/sessions/live/team/enrichment-router/sleep', '1280: called remote team sleep endpoint, got ' + JSON.stringify(calls1));
        let st = await read1280();
        check(!st.teams.includes('@box/enrichment-router') && st.teams.length === 2, '1280: remote slept team leaves awake list immediately (even when selected + terminal_gone + unread + hovered), got ' + JSON.stringify(st));
        check(st.fold && st.fold.text === '1 asleep team' && st.fold.exp === 'false', '1280: asleep fold shows "1 asleep team", got ' + JSON.stringify(st));

        // Now also sleep a local team (beta-local, with its Orchestrator selected)
        await ev(`(() => {
            const bOrch = T.state.liveSessions.find(s => s.session_id === 'loc-b-orch');
            T.state.currentSession = { ...bOrch, type: 'live' };
            T.render.renderLiveSessions(T.state.liveSessions);
            const row = document.querySelector('#live-sessions-list .desktop-team-row:has([data-team="beta-local"])');
            row.querySelector('.sidebar-kebab-btn').click();
            row.querySelector('[data-on-click="team-sleep"][data-mode="sleep"]').click();
            return true;
        })()`);
        await waitFor(`(() => { const m = document.getElementById('confirm-modal'); return !!m && getComputedStyle(m).display !== 'none'; })()`, '1280: local Sleep team confirm modal opens', 4000);
        await ev(`document.getElementById('confirm-modal-yes').click(); true`);
        await waitFor(`window.__sleepCalls.length >= 2`, '1280: local Sleep team POST sent', 4000);
        await ev(framesJs(4));

        st = await read1280();
        check(JSON.stringify(st.teams) === JSON.stringify(['alpha-local']), '1280: local slept team also moves into asleep fold, got ' + JSON.stringify(st));
        check(st.fold && st.fold.text === '2 asleep teams' && st.fold.exp === 'false', '1280: asleep fold shows "2 asleep teams", got ' + JSON.stringify(st));

        // Expand asleep teams: both slept teams appear after alpha-local
        if (st.fold) {
            await ev(`document.querySelector('#live-sessions-list .teams-asleep-row button').click(); true`);
            await ev(framesJs(3));
            st = await read1280();
            check(st.teams.length === 3 && st.teams[0] === 'alpha-local' && st.fold?.text === 'Hide asleep teams', '1280: expanding asleep fold lists both slept teams after alpha-local, got ' + JSON.stringify(st));
        }

        // ── 390: Phone Teams view + Phone Drawer ──
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(installSleepStub);
        await ev(`(() => {
            localStorage.removeItem('coral-teams-show-all');
            localStorage.removeItem('coral-phone-agents-view');
            T.state.hub = true;
            T.state.servers = [{ id: 'box', label: 'Box', status: 'online' }];
            T.state.selectedTeam = null;
            T.state.atWelcome = false;
            T.state.liveSessions = ${JSON.stringify(baseSessions())};
            const remOrch = T.state.liveSessions.find(s => s.session_id === 'rem-orch');
            T.state.currentSession = { ...remOrch, type: 'live' };
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);
        await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row').length === 3`, '390: three awake phone teams', 6000);
        await ev(framesJs(3));

        // Sleep the remote team at 390
        await ev(`window.toggleTeamSleep('@box/enrichment-router', 'sleep'); true`);
        await waitFor(`(() => { const m = document.getElementById('confirm-modal'); return !!m && getComputedStyle(m).display !== 'none'; })()`, '390: confirm modal opens', 4000);
        await ev(`document.getElementById('confirm-modal-yes').click(); true`);
        await waitFor(`window.__sleepCalls.length >= 1`, '390: remote Sleep team POST sent', 4000);
        await ev(framesJs(4));

        const p390 = await ev(`(() => {
            const teams = [...document.querySelectorAll('#mobile-session-list .desktop-team-row')].map(b => b.querySelector('[data-team]').dataset.team);
            const fold = document.querySelector('#mobile-session-list [data-on-click="teams-show-all"]');
            return { teams, fold: fold ? { text: fold.textContent.trim(), exp: fold.getAttribute('aria-expanded'), area: (${TOUCH_AREA})(fold) } : null };
        })()`);
        check(!p390.teams.includes('@box/enrichment-router') && p390.teams.length === 2, '390 phone Teams view: slept remote team moves into asleep fold within one redraw, got ' + JSON.stringify(p390));
        check(p390.fold && p390.fold.text === '1 asleep team' && p390.fold.exp === 'false' && p390.fold.area.h >= 43.5, '390 phone Teams view: "1 asleep team" 44px fold button, got ' + JSON.stringify(p390));

        assert.equal(found.length, 0, '\n' + found.join('\n'));
        console.log('PASS teams_sleep_moves_to_asleep: sleeping a local or remote team moves it into the asleep fold within one redraw at 1280 and 390');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e.message || e); process.exitCode = 1; });
