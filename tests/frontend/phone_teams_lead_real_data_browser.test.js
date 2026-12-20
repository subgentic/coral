// Task #27904 (follow-up from #27878): on a phone, a team's lead/Orchestrator is the agent titled Orchestrator
// (board_job_title, else role/display_name/name; shown agents first, then all live team agents; flag only as fallback;
// an explicit board_is_orchestrator === false still excludes). Real teams give board_is_orchestrator (can-peek) to
// DevOps and Release Prep too, so picking by the flag first promoted DevOps, marked it Open, and gave it the team
// Orchestrator chat header instead of the real (including sleeping or remote) Orchestrator.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({
            source: PRELOAD + `\nlocalStorage.removeItem('coral-phone-agents-view');(() => { const f = window.fetch; window.fetch = (u, o) => String(u?.url || u).includes('/api/system/auth-status') ? Promise.resolve(new Response(JSON.stringify({ authenticated: true, password_set: true, strict_local_auth: true, local: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })) : f(u, o); })();`
        });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await install();

        // Seed 6 teams covering all real-shaped leadOf rules on the phone:
        // 1. coral-go-team: DevOps and Release Prep carry board_is_orchestrator: true and sit before awake Orchestrator.
        // 2. night-team: DevOps, Release Prep (awake) and Asleep Helper (asleep) carry board_is_orchestrator: true; custom-named Night Lead (board_job_title: Orchestrator) is asleep.
        // 3. coral-hub (@epoch): flagged Hub Dev awake; Maya (asleep) titled Orchestrator via role (no board_job_title, no flag).
        // 4. flag-fallback-team: no agent titled Orchestrator -> falls back to board_is_orchestrator: true (Captain).
        // 5. excluded-team: agent titled Orchestrator has explicit board_is_orchestrator: false -> excluded.
        // 6. shown-first-team: asleep Old Orch sits before awake Live Orch -> shown (awake) Orchestrator wins.
        await ev(`(() => {
            for (const k of Object.keys(localStorage)) if (/^coral-(phone-team-open|sleeping-expanded):/.test(k)) localStorage.removeItem(k);
            const m = window.__m;
            for (const id of Object.keys(m.agents)) delete m.agents[id];
            const specs = [
                // 1. coral-go-team
                ['go-devops', 'coral-go-team', 'DevOps Engineer', { board_is_orchestrator: true, board_job_title: 'DevOps Engineer', sleeping: false }],
                ['go-relprep', 'coral-go-team', 'Release Prep', { board_is_orchestrator: true, board_job_title: 'Release Prep', sleeping: false }],
                ['go-orch', 'coral-go-team', 'Orchestrator', { board_is_orchestrator: true, board_job_title: 'Orchestrator', sleeping: false }],
                ['go-rev', 'coral-go-team', 'Reviewer', { board_is_orchestrator: false, board_job_title: 'Reviewer', sleeping: false }],
                // 2. night-team (Orchestrator asleep behind several flagged agents)
                ['nt-relprep', 'night-team', 'Release Prep', { board_is_orchestrator: true, board_job_title: 'Release Prep', sleeping: false }],
                ['nt-devops', 'night-team', 'DevOps Engineer', { board_is_orchestrator: true, board_job_title: 'DevOps Engineer', sleeping: false }],
                ['nt-worker', 'night-team', 'Worker', { board_is_orchestrator: false, board_job_title: 'Worker', sleeping: false }],
                ['nt-helper', 'night-team', 'Asleep Helper', { board_is_orchestrator: true, board_job_title: 'Helper', sleeping: true }],
                ['nt-lead', 'night-team', 'Night Lead', { board_is_orchestrator: true, board_job_title: 'Orchestrator', sleeping: true }],
                // 3. coral-hub on remote computer epoch (role fallback + asleep)
                ['hub-dev', 'coral-hub', 'Hub Dev', { board_is_orchestrator: true, board_job_title: 'Hub Dev', server: 'epoch', sleeping: false }],
                ['hub-maya', 'coral-hub', 'Maya', { board_is_orchestrator: null, board_job_title: '', role: 'Orchestrator', server: 'epoch', sleeping: true }],
                // 4. flag-fallback-team (no Orchestrator title -> flag fallback)
                ['fb-worker', 'flag-fallback-team', 'Worker A', { board_is_orchestrator: false, board_job_title: 'Worker', sleeping: false }],
                ['fb-cap', 'flag-fallback-team', 'Captain', { board_is_orchestrator: true, board_job_title: 'Team Lead', sleeping: false }],
                // 5. excluded-team (explicit false excludes titled Orchestrator)
                ['ex-orch', 'excluded-team', 'Excluded Orch', { board_is_orchestrator: false, board_job_title: 'Orchestrator', sleeping: false }],
                ['ex-worker', 'excluded-team', 'Worker B', { board_is_orchestrator: false, board_job_title: 'Worker', sleeping: false }],
                // 6. shown-first-team (awake Orchestrator wins over earlier asleep Orchestrator)
                ['sf-old', 'shown-first-team', 'Old Orch', { board_is_orchestrator: true, board_job_title: 'Orchestrator', sleeping: true }],
                ['sf-live', 'shown-first-team', 'Live Orch', { board_is_orchestrator: true, board_job_title: 'Orchestrator', sleeping: false }],
            ];
            const extra = {};
            for (const [id, team, display, opts] of specs) {
                extra[id + '-id'] = opts;
                m.add(id, display[0], 2, {
                    board_project: team,
                    display_name: display,
                    server: opts.server || 'local',
                    sleeping: opts.sleeping,
                    board_is_orchestrator: opts.board_is_orchestrator,
                });
            }
            const now = new Date(Date.now() - 60000).toISOString();
            const baseEntry = m.entry.bind(m);
            m.entry = a => {
                const e = extra[a.session_id] || {};
                return {
                    ...baseEntry(a),
                    server: e.server || 'local',
                    board_is_orchestrator: e.board_is_orchestrator,
                    board_job_title: e.board_job_title || '',
                    ...(e.role ? { role: e.role } : {}),
                    summary: 'Work in progress',
                    last_activity: now,
                };
            };
            T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a));
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);

        await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row').length === 6`, 'six team rows', 5000);

        const expandTeam = async (key) => {
            // Observe the real team-name action's chosen lead, rather than the
            // removed compact row's "Open" label. A no-lead team opens its page.
            const team = `#mobile-session-list .desktop-team-row:has(.desktop-team-fold[data-team=${JSON.stringify(key)}])`;
            await ev(`document.querySelector('${team} .desktop-team-toggle').click(); true`);
            await waitFor(`T.state.selectedTeam === ${JSON.stringify(key)} || (() => {const c=T.state.currentSession;const s=T.state.liveSessions.find(s=>s.session_id===c?.session_id);return !!document.querySelector('#live-session-view')?.getClientRects().length && s && (s.server&&s.server!=='local'?'@'+s.server+'/':'')+s.board_project===${JSON.stringify(key)};})()`, 'team name chooses lead or page for '+key,6000);
            await ev(`(() => {window.__observedLeads ||= {}; window.__observedLeads[${JSON.stringify(key)}]=document.getElementById('phone-team-chat-identity')?T.state.currentSession?.session_id:null;return true;})()`);
            // Observing the name action may select a sleeping lead. Move to a
            // known awake non-lead before returning home: selected sleeping rows
            // intentionally remain visible outside their sleeping disclosure.
            await ev(`window.selectLiveSession('go-devops', 'claude', 'go-devops-id', 'local'); true`);
            await waitFor(`T.state.currentSession?.session_id === 'go-devops-id'`, 'neutral awake selection before fold observation',4000);
            await ev(`window.__coral._goHome(); true`);
            await waitFor(`!!document.querySelector('${team} .desktop-team-fold')?.getClientRects().length`, 'back to team '+key,4000);
            await ev(`(() => {const b=document.querySelector('${team} .desktop-team-fold');if(b.getAttribute('aria-expanded')!=='true')b.click();return true;})()`);
            await waitFor(`!!document.querySelector('${team} .desktop-team-agents')`, 'expanded '+key,4000);
            await ev(`(() => {const b=document.querySelector('${team} [data-on-click="group-sleeping-expand"]');if(b?.getAttribute('aria-expanded')==='true')b.click();return true;})()`);
        };
        const inlineRows = (key) => ev(`[...document.querySelectorAll('#mobile-session-list .desktop-team-row:has(.desktop-team-fold[data-team=${JSON.stringify(key)}]) .desktop-team-agents .session-group-item')].map(b => ({name:b.querySelector('.session-label-name').textContent,state:b.dataset.sessionId===window.__observedLeads[${JSON.stringify(key)}]?'Open':b.querySelector('.session-status-line').textContent,sid:b.dataset.sessionId}))`);
        const expandAsleep = async (key) => {
            await ev(`document.querySelector('#mobile-session-list .desktop-team-row:has(.desktop-team-fold[data-team=${JSON.stringify(key)}]) .desktop-team-agents [data-on-click="group-sleeping-expand"]').click(); true`);
            await waitFor(`document.querySelector('#mobile-session-list .desktop-team-row:has(.desktop-team-fold[data-team=${JSON.stringify(key)}]) .desktop-team-agents [data-on-click="group-sleeping-expand"]')?.getAttribute('aria-expanded') === 'true'`, 'asleep expanded ' + key, 4000);
        };
        const tapRowAndCheck = async (key, sid, expectTeamHeader, expectTeamName) => {
            await ev(`document.querySelector('#mobile-session-list .desktop-team-row:has(.desktop-team-fold[data-team=${JSON.stringify(key)}]) .desktop-team-agents .session-group-item[data-session-id=${JSON.stringify(sid)}]').click(); true`);
            await waitFor(`T.state.currentSession?.session_id === ${JSON.stringify(sid)}`, 'opened ' + sid, 5000);
            const hdr = await ev(`(() => { const id = document.getElementById('phone-team-chat-identity'); return { on: !!id, text: id?.textContent || '', roster: !!document.querySelector('[data-phone-team-roster]'), cls: document.getElementById('live-session-view')?.classList.contains('phone-team-chat') || false }; })()`);
            assert.equal(hdr.on, expectTeamHeader, `${sid}: team header expected=${expectTeamHeader}, got=${JSON.stringify(hdr)}`);
            assert.equal(hdr.roster, expectTeamHeader, `${sid}: roster button expected=${expectTeamHeader}`);
            assert.equal(hdr.cls, expectTeamHeader, `${sid}: phone-team-chat class expected=${expectTeamHeader}`);
            if (expectTeamHeader && expectTeamName) {
                assert.ok(hdr.text.includes(expectTeamName) && hdr.text.includes('Orchestrator'), `${sid}: header names ${expectTeamName} Orchestrator, got ${hdr.text}`);
            }
        };
        const goBack = async () => {
            await ev(`document.querySelector('[data-on-click="mobile-back"]').click(); true`);
            await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row').length === 6`, 'back to phone teams list', 5000);
        };

        // 1. coral-go-team: Orchestrator is first and marked Open; DevOps and Release Prep are NOT promoted or marked Open.
        await expandTeam('coral-go-team');
        const goRows = await inlineRows('coral-go-team');
        assert.equal(goRows[0].name, 'Orchestrator', 'coral-go-team: Orchestrator sits first ahead of flagged DevOps/Release Prep: ' + JSON.stringify(goRows));
        assert.equal(goRows[0].state, 'Open', 'coral-go-team: Orchestrator row is labeled Open');
        for (const nonLead of ['DevOps Engineer', 'Release Prep', 'Reviewer']) {
            const r = goRows.find(x => x.name === nonLead);
            assert.ok(r && r.state !== 'Open', `coral-go-team: ${nonLead} is not labeled Open: ${JSON.stringify(r)}`);
        }
        // Tapping flagged DevOps opens DevOps as an individual agent (NO team Orchestrator header).
        await tapRowAndCheck('coral-go-team', 'go-devops-id', false);
        await goBack();
        // Tapping Orchestrator opens the team Orchestrator header and team sheet marks only Orchestrator Open.
        await tapRowAndCheck('coral-go-team', 'go-orch-id', true, 'coral-go-team');
        await ev(`document.querySelector('[data-phone-team-roster]').click(); true`);
        await waitFor(`document.querySelectorAll('.phone-team-sheet[open] .phone-team-sheet-agent').length === 4`, 'coral-go-team sheet rows', 4000);
        const sheetRows = await ev(`[...document.querySelectorAll('.phone-team-sheet[open] .phone-team-sheet-agent')].map(b => ({ name: b.querySelector('strong').textContent, state: b.querySelector('.phone-team-agent-state').textContent }))`);
        assert.equal(sheetRows[0].name, 'Orchestrator', 'team sheet: Orchestrator is first: ' + JSON.stringify(sheetRows));
        assert.deepEqual(sheetRows.filter(r => r.state === 'Open').map(r => r.name), ['Orchestrator'], 'team sheet: only Orchestrator is labeled Open');
        await ev(`document.querySelector('[data-on-click="phone-team-sheet-close"]').click(); true`);
        await goBack();

        // 2. night-team: several flagged awake agents, Orchestrator (Night Lead) is asleep.
        await expandTeam('night-team');
        const ntAwake = await inlineRows('night-team');
        assert.deepEqual(ntAwake.filter(r => r.state === 'Open'), [], 'night-team: no awake flagged agent is labeled Open while Orchestrator is asleep: ' + JSON.stringify(ntAwake));
        await tapRowAndCheck('night-team', 'nt-relprep-id', false);
        await goBack();
        await expandAsleep('night-team');
        const ntAll = await inlineRows('night-team');
        const ntAsleep = ntAll.slice(ntAwake.length);
        assert.equal(ntAsleep[0].name, 'Night Lead', 'night-team asleep fold: sleeping Orchestrator sits first ahead of flagged Asleep Helper: ' + JSON.stringify(ntAsleep));
        assert.equal(ntAsleep[0].state, 'Open', 'night-team asleep fold: Night Lead is labeled Open');
        assert.notEqual(ntAsleep[1].state, 'Open', 'night-team asleep fold: flagged Asleep Helper is not labeled Open');
        await tapRowAndCheck('night-team', 'nt-lead-id', true, 'night-team');
        await goBack();

        // 3. coral-hub on remote computer epoch: Maya titled Orchestrator via role, asleep, while Hub Dev has flag.
        const hubKey = '@epoch/coral-hub';
        await expandTeam(hubKey);
        const hubAwake = await inlineRows(hubKey);
        assert.equal(hubAwake[0].name, 'Hub Dev');
        assert.notEqual(hubAwake[0].state, 'Open', 'coral-hub: flagged Hub Dev is not labeled Open');
        await expandAsleep(hubKey);
        const hubAll = await inlineRows(hubKey);
        const mayaRow = hubAll.find(r => r.name === 'Maya');
        assert.ok(mayaRow && mayaRow.state === 'Open', 'coral-hub: sleeping role=Orchestrator Maya is labeled Open: ' + JSON.stringify(hubAll));
        await tapRowAndCheck(hubKey, 'hub-maya-id', true, 'coral-hub');
        await goBack();

        // 4. flag-fallback-team: no agent titled Orchestrator -> falls back to board_is_orchestrator: true.
        await expandTeam('flag-fallback-team');
        const fbRows = await inlineRows('flag-fallback-team');
        assert.equal(fbRows[0].name, 'Captain', 'flag-fallback-team: flagged Captain sits first when none is titled Orchestrator');
        assert.equal(fbRows[0].state, 'Open', 'flag-fallback-team: Captain is labeled Open via flag fallback');
        await tapRowAndCheck('flag-fallback-team', 'fb-cap-id', true, 'flag-fallback-team');
        await goBack();

        // 5. excluded-team: explicit board_is_orchestrator: false excludes agent titled Orchestrator.
        await expandTeam('excluded-team');
        const exRows = await inlineRows('excluded-team');
        assert.deepEqual(exRows.filter(r => r.state === 'Open'), [], 'excluded-team: explicit board_is_orchestrator=false excludes titled Orchestrator: ' + JSON.stringify(exRows));
        await tapRowAndCheck('excluded-team', 'ex-orch-id', false);
        await goBack();

        // 6. shown-first-team: awake Orchestrator wins over earlier asleep Orchestrator.
        await expandTeam('shown-first-team');
        await expandAsleep('shown-first-team');
        const sfRows = await inlineRows('shown-first-team');
        assert.deepEqual(sfRows.filter(r => r.state === 'Open').map(r => r.name), ['Live Orch'], 'shown-first-team: shown (awake) Orchestrator wins over earlier asleep Orchestrator: ' + JSON.stringify(sfRows));

        console.log('phone_teams_lead_real_data_browser: ok (title priority, asleep lead, remote role, flag fallback, explicit false, shown first)');
    } finally {
        await removeBoards(ev, ['coral-go-team', 'night-team', 'flag-fallback-team', 'excluded-team', 'shown-first-team']);
        await client.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
