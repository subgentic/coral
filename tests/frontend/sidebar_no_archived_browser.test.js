// The sidebar has no Archived section (task #23868, the Operator: "users can go to the inbox for that"): archived agents and archived teams are not in the team list, not under Show all teams,
// on a computer (1280) or a phone (390). The Inbox still lists them (archived_agents_browser, team_archive_browser, archive_real_browser). Drives Chrome over CDP (agent_view_harness); run_cdp_suites.mjs finds it by its name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const LISTS = { 1280: '#live-sessions-list', 390: '#mobile-session-list' };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            const list = LISTS[width], mobile = width === 390;
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE });
            await Page.loadEventFired();
            await install();
            await ev(`localStorage.clear()`);
            // Six teams (more than the few that are all listed), two of them idle; an archived team; archived agents on a team and none.
            await ev(`(() => {
                const m = window.__m;
                for (const t of ['alpha', 'beta', 'gamma', 'delta']) m.add(t + '-lead', t[0].toUpperCase(), 60, { sleeping: false, board_project: 'team-' + t });
                for (const t of ['idle1', 'idle2']) m.add(t + '-lead', 'I', 60, { sleeping: true, board_project: 'team-' + t });
                m.add('gone-lead', 'G', 60, { archived: true, sleeping: true, team_archived: true, board_project: 'team-gone' });
                m.add('gone-dev', 'H', 60, { archived: true, sleeping: true, team_archived: true, board_project: 'team-gone' });
                m.add('alpha-old', 'O', 60, { archived: true, board_project: 'team-alpha' });
                m.add('solo-old', 'S', 60, { archived: true });
                T.render.renderLiveSessions(T.state.liveSessions);
            })()`);
            if (mobile) {
                await ev(`(async () => { const mob = await import((window.__coralStatic||'/static/')+'mobile.js'); mob.syncMobileAgentList(); return true; })()`);
                await waitFor(`!!document.querySelector('${list} [data-on-click="desktop-team-fold"]')`, `${width}: team rows drawn`, 5000);
                await ev(`(() => { for (let i = 0; i < 100; i++) { const b = document.querySelector('${list} [data-on-click="desktop-team-fold"][aria-expanded="false"]'); if (!b) break; b.click(); } return true; })()`);
            }
            await openDesktopTeams(ev); // #27886: the desktop list is Teams: open every team to draw its agents
            await waitFor(`!!document.querySelector('${list} li[data-session-id="alpha-lead-id"]')`, `${width}: the list is drawn`, 4000);
            const seen = () => ev(`(() => { const l = document.querySelector('${list}'); return { fold: !!l.querySelector('.archived-summary-row, .archived-team-caption'), text: /Archived/.test(l.innerText), ids: [...l.querySelectorAll('li[data-session-id]')].map(li => li.dataset.sessionId), teams: [...l.querySelectorAll('.session-team-group > .board-card-header, .desktop-team-row > .desktop-team-line .desktop-team-head strong')].map(h => h.innerText.replace(/\\s+/g, ' ').trim()) }; })()`);
            const gone = ['gone-lead-id', 'gone-dev-id', 'alpha-old-id', 'solo-old-id'];
            let v = await seen();
            assert.ok(!v.fold && !v.text, `${width}: no Archived fold or caption in the list ` + JSON.stringify(v));
            assert.ok(gone.every(id => !v.ids.includes(id)), `${width}: no archived agent row ` + JSON.stringify(v.ids));
            // Show all teams: the idle teams come, the archived one does not
            // Show all teams is drawn once active_teams.js is in: the list asks for it after its first paint (group_cards.js, phone_drawer.js), so wait for the row, not the first draw (task #23953)
            await waitFor(`!!document.querySelector('${list} [data-on-click="teams-show-all"]')`, `${width}: Show all teams is drawn`, 8000);
            if (mobile) await ev(`document.querySelector('${list} [data-on-click="teams-show-all"]').click(); true`); // #27886: the desktop fixture opened every team with Show all teams already on, so its row reads Hide asleep teams
            await waitFor(`/Hide asleep teams/.test(document.querySelector('${list}').innerText)`, `${width}: Show all teams opens`, 4000);
            v = await seen();
            assert.ok(v.ids.includes('idle1-lead-id') && v.ids.includes('idle2-lead-id') || v.teams.length >= 6, `${width}: the idle teams are listed with Show all teams ` + JSON.stringify(v));
            assert.ok(!v.fold && !v.text && gone.every(id => !v.ids.includes(id)) && !v.teams.some(t => /gone/i.test(t)), `${width}: Show all teams lists no archived team or agent ` + JSON.stringify(v));
            console.log(`   ✓ ${width}: no Archived fold, no archived team or agent, with Show all teams open`);
        }
        console.log('PASS sidebar_no_archived_browser: the sidebar has no Archived section at 1280 and 390');
    } finally {
        await client.close();
    }
})().catch(err => { console.error(err); process.exit(1); });
