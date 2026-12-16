// Task #26968 (Operator report on v2.1.48 live, desktop Teams view + phone team sheet):
// In an open team's roster in Teams view, asleep members fold behind one "N asleep" row
// (unfolded only on click), even when only 1-3 members are asleep or every agent was put to sleep
// one by one without sleeping the team. A selected/open asleep agent stays visible while the rest fold.
// An all-asleep team never shows a stray "No task N" subgroup header (even if a member has terminal_gone).
// Tested for both a remote computer team (@box/enrichment-router) and a local team, at 1280 and 390.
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
    status: 'Sleeping',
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
    sleeping: true,
    sleep_reason: null,
    board_unread: 0,
    board_is_orchestrator: false,
    ...overrides,
});

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({
            source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); localStorage.removeItem('coral-teams-show-all'); localStorage.removeItem('coral-phone-agents-view');`,
        });

        const remoteAllAsleep = [
            makeSession({ session_id: 'rem-orch', name: 'orch', display_name: 'Orchestrator', server: 'box', board_project: 'enrichment-router', board_is_orchestrator: true }),
            makeSession({ session_id: 'rem-lead', name: 'lead', display_name: 'Lead', server: 'box', board_project: 'enrichment-router' }),
            makeSession({ session_id: 'rem-rev', name: 'rev', display_name: 'Reviewer', server: 'box', board_project: 'enrichment-router' }),
            makeSession({ session_id: 'rem-dev', name: 'dev', display_name: 'DevOps Engineer', server: 'box', board_project: 'enrichment-router' }),
            makeSession({ session_id: 'rem-qa', name: 'qa', display_name: 'QA', server: 'box', board_project: 'enrichment-router' }),
        ];
        const localMixed = [
            makeSession({ session_id: 'loc-orch', name: 'loc-orch', display_name: 'Orchestrator', server: 'local', board_project: 'local-mixed', board_is_orchestrator: true, sleeping: false, status: 'Idle' }),
            makeSession({ session_id: 'loc-w1', name: 'loc-w1', display_name: 'Builder', server: 'local', board_project: 'local-mixed', sleeping: false, working: true, status: 'Working' }),
            makeSession({ session_id: 'loc-s1', name: 'loc-s1', display_name: 'Nap One', server: 'local', board_project: 'local-mixed', sleeping: true }),
            makeSession({ session_id: 'loc-s2', name: 'loc-s2', display_name: 'Nap Two', server: 'local', board_project: 'local-mixed', sleeping: true }),
        ];

        // ── 1280: Desktop Teams view ──
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);

        const seed1280 = async (sessions, opts = {}) => {
            await ev(`(() => {
                for (const k of Object.keys(localStorage)) if (k.startsWith('coral-sleeping-expanded:')) localStorage.removeItem(k);
                localStorage.setItem('coral-desktop-agent-view', 'teams');
                localStorage.setItem('coral-teams-show-all', ${JSON.stringify(opts.showAll ? 'true' : 'false')});
                T.state.hub = true;
                T.state.servers = [{ id: 'box', label: 'Box', status: 'online' }];
                T.state.selectedTeam = null;
                T.state.atWelcome = false;
                T.state.liveSessions = ${JSON.stringify(sessions)};
                T.state.currentSession = ${opts.selectId ? `(() => { const s = T.state.liveSessions.find(x => x.session_id === ${JSON.stringify(opts.selectId)}); return s ? { ...s, type: 'live' } : null; })()` : 'null'};
                T.render.renderLiveSessions(T.state.liveSessions);
                document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
                return true;
            })()`);
            await ev(framesJs(4));
        };

        const openRoster1280 = async (teamKey) => {
            await waitFor(`!!document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"][data-team=${JSON.stringify(teamKey)}]')`, '1280: team fold button present for ' + teamKey, 6000);
            await ev(`(() => { const b = document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"][data-team=${JSON.stringify(teamKey)}]'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
            await waitFor(`!!document.querySelector('.desktop-team-row:has([data-team=${JSON.stringify(teamKey)}]) .desktop-team-agents')`, '1280: roster opens for ' + teamKey, 4000);
            await ev(framesJs(3));
        };

        const readRoster1280 = (teamKey) => ev(`(() => {
            const ul = document.querySelector('.desktop-team-row:has([data-team=${JSON.stringify(teamKey)}]) .desktop-team-agents');
            if (!ul) return null;
            const rows = [...ul.querySelectorAll('.session-group-item')].map(li => ({ id: li.dataset.sessionId, current: li.classList.contains('list-row-current'), asleep: li.classList.contains('sleeping') }));
            const subs = [...ul.querySelectorAll('.status-sub')].map(li => li.textContent.replace(/\\s+/g, ' ').trim());
            const fold = ul.querySelector('.sleeping-summary-row button');
            return { rows, subs, fold: fold ? { text: fold.textContent.replace(/\\s+/g, ' ').trim(), exp: fold.getAttribute('aria-expanded') } : null };
        })()`);

        // Case 1a: Remote all-asleep team (5 members put to sleep one-by-one), none selected
        await seed1280([...remoteAllAsleep, ...localMixed], { showAll: true });
        await openRoster1280('@box/enrichment-router');
        let r = await readRoster1280('@box/enrichment-router');
        check(r && r.rows.length === 0, '1280 remote all-asleep (unselected): zero unfolded rows, got ' + JSON.stringify(r));
        check(r && r.subs.length === 0, '1280 remote all-asleep (unselected): zero No task / On a task headers, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === '5 sleeping agents' && r.fold.exp === 'false', '1280 remote all-asleep (unselected): folded "5 sleeping agents" row, got ' + JSON.stringify(r));
        // Unfold on click, then re-fold
        if (r && r.fold) {
            await ev(`document.querySelector('.desktop-team-row:has([data-team="@box/enrichment-router"]) .sleeping-summary-row button').click(); true`);
            await ev(framesJs(3));
            const open = await readRoster1280('@box/enrichment-router');
            check(open && open.rows.length === 5 && open.fold?.exp === 'true', '1280 remote all-asleep: click unfolds all 5 rows, got ' + JSON.stringify(open));
            await ev(`document.querySelector('.desktop-team-row:has([data-team="@box/enrichment-router"]) .sleeping-summary-row button').click(); true`);
            await ev(framesJs(3));
            const closed = await readRoster1280('@box/enrichment-router');
            check(closed && closed.rows.length === 0 && closed.fold?.exp === 'false', '1280 remote all-asleep: second click re-folds, got ' + JSON.stringify(closed));
        }

        // Case 1b: Remote all-asleep team with Orchestrator selected
        await seed1280([...remoteAllAsleep, ...localMixed], { selectId: 'rem-orch' });
        await openRoster1280('@box/enrichment-router');
        r = await readRoster1280('@box/enrichment-router');
        check(r && r.rows.length === 1 && r.rows[0].id === 'rem-orch' && r.rows[0].current, '1280 remote all-asleep (orch selected): only selected Orchestrator visible, got ' + JSON.stringify(r));
        check(r && r.subs.length === 0, '1280 remote all-asleep (orch selected): no No task header, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === '4 sleeping agents' && r.fold.exp === 'false', '1280 remote all-asleep (orch selected): other 4 fold into "4 sleeping agents", got ' + JSON.stringify(r));

        // Case 1c: Remote all-asleep team matching Operator photo (Orchestrator selected + 1 terminal_gone + 3 plain asleep)
        const photoCase = remoteAllAsleep.map(s => s.session_id === 'rem-qa' ? { ...s, sleep_reason: 'terminal_gone' } : s);
        await seed1280([...photoCase, ...localMixed], { selectId: 'rem-orch' });
        await openRoster1280('@box/enrichment-router');
        r = await readRoster1280('@box/enrichment-router');
        check(r && r.subs.length === 0, '1280 photo case (1 terminal_gone + 3 plain asleep): no stray "No task 1" header, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === '3 sleeping agents' && r.fold.exp === 'false', '1280 photo case: 3 plain asleep members fold behind "3 sleeping agents" (not left unfolded by <=3 cap), got ' + JSON.stringify(r));
        check(r && r.rows.map(x => x.id).sort().join(',') === 'rem-orch,rem-qa', '1280 photo case: only selected Orchestrator and terminal_gone row visible, got ' + JSON.stringify(r));

        // Case 1d: Local mixed team (2 awake + 2 asleep), unselected asleep -> 2 asleep fold; selected asleep -> stays visible + 1 asleep fold
        await seed1280([...remoteAllAsleep, ...localMixed], { selectId: 'loc-orch' });
        await openRoster1280('local-mixed');
        r = await readRoster1280('local-mixed');
        check(r && r.rows.filter(x => x.asleep).length === 0 && r.rows.length === 2, '1280 local mixed: only 2 awake rows visible, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === '2 sleeping agents' && r.fold.exp === 'false', '1280 local mixed: 2 asleep members fold behind "2 sleeping agents", got ' + JSON.stringify(r));
        await seed1280([...remoteAllAsleep, ...localMixed], { selectId: 'loc-s1' });
        await openRoster1280('local-mixed');
        r = await readRoster1280('local-mixed');
        check(r && r.rows.some(x => x.id === 'loc-s1' && x.current) && r.rows.filter(x => x.asleep).length === 1, '1280 local mixed (asleep selected): selected asleep member visible, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === '1 sleeping agent' && r.fold.exp === 'false', '1280 local mixed (asleep selected): remaining 1 folds behind "1 sleeping agent", got ' + JSON.stringify(r));

        // ── 390: Phone Teams roster sheet ──
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => {
            for (const k of Object.keys(localStorage)) if (k.startsWith('coral-sleeping-expanded:')) localStorage.removeItem(k);
            localStorage.removeItem('coral-phone-agents-view');
            T.state.hub = true;
            T.state.servers = [{ id: 'box', label: 'Box', status: 'online' }];
            T.state.liveSessions = ${JSON.stringify([...remoteAllAsleep, ...localMixed])};
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);
        await ev(framesJs(4));

        // Open remote all-asleep team's roster sheet with Orchestrator selected
        await ev(`(async () => {
            const m = await import((window.__coralStatic || '/static/') + 'phone_teams.js');
            const orch = T.state.liveSessions.find(s => s.session_id === 'rem-orch');
            T.state.currentSession = { ...orch, type: 'live' };
            m.syncPhoneTeams();
            m.syncPhoneTeamHeader(T.state.currentSession);
            document.querySelector('#phone-team-chat-identity')?.click();
            return true;
        })()`);
        await waitFor(`!!document.querySelector('.phone-team-sheet[open]')`, '390: phone team sheet opens', 5000);
        await ev(framesJs(3));
        const readSheet = () => ev(`(() => {
            const d = document.querySelector('.phone-team-sheet[open]');
            if (!d) return null;
            const rows = [...d.querySelectorAll('.phone-team-sheet-agent')].map(b => ({ id: b.dataset.sessionId, current: b.classList.contains('is-current') }));
            const fold = d.querySelector('[data-on-click="phone-team-sheet-asleep"]');
            return { rows, fold: fold ? { text: fold.textContent.replace(/\\s+/g, ' ').trim(), exp: fold.getAttribute('aria-expanded'), area: (${TOUCH_AREA})(fold) } : null };
        })()`);
        let s390 = await readSheet();
        check(s390 && s390.rows.length === 1 && s390.rows[0].id === 'rem-orch', '390 remote all-asleep sheet: only selected Orchestrator visible, got ' + JSON.stringify(s390));
        check(s390 && s390.fold && s390.fold.text === '4 asleep' && s390.fold.exp === 'false' && s390.fold.area.h >= 43.5, '390 remote all-asleep sheet: "4 asleep" 44px fold button, got ' + JSON.stringify(s390));
        if (s390 && s390.fold) {
            await ev(`document.querySelector('.phone-team-sheet[open] [data-on-click="phone-team-sheet-asleep"]').click(); true`);
            await ev(framesJs(3));
            const s390Open = await readSheet();
            check(s390Open && s390Open.rows.length === 5 && s390Open.fold?.exp === 'true', '390 remote all-asleep sheet: click unfolds all 5 rows, got ' + JSON.stringify(s390Open));
        }

        // Open local mixed team's roster sheet (2 awake + 2 asleep)
        await ev(`(async () => {
            const m = await import((window.__coralStatic || '/static/') + 'phone_teams.js');
            const orch = T.state.liveSessions.find(s => s.session_id === 'loc-orch');
            T.state.currentSession = { ...orch, type: 'live' };
            m.syncPhoneTeamHeader(T.state.currentSession);
            document.querySelector('#phone-team-chat-identity')?.click();
            return true;
        })()`);
        await waitFor(`!!document.querySelector('.phone-team-sheet[open]')`, '390: local mixed team sheet opens', 5000);
        await ev(framesJs(3));
        s390 = await readSheet();
        check(s390 && s390.rows.length === 2 && s390.fold && s390.fold.text === '2 asleep' && s390.fold.exp === 'false', '390 local mixed sheet: 2 awake + "2 asleep" fold, got ' + JSON.stringify(s390));

        assert.equal(found.length, 0, '\n' + found.join('\n'));
        console.log('PASS teams_asleep_members_fold: asleep members fold behind "N asleep" in open Teams view (local & remote, 1280 & 390)');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e.message || e); process.exitCode = 1; });
