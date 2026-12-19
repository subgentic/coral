// #26472: Teams folds sleeping members, shows whole counts, and counts awake members consistently on a phone.
// The team has one agent waiting on the person and one file in review: the row counts the blocked agent only (task #27118).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    const problems = [], measurements = [];
    const shot = require('./helpers/scene_shots')(Page, 'team-counts');
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view','teams'); localStorage.setItem('coral-phone-agents-view','teams'); localStorage.setItem('coral-group-team','true'); localStorage.setItem('coral-group-task','true'); localStorage.removeItem('coral-sleeping-expanded:atlas'); localStorage.removeItem('coral-status-folded');` });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: width === 1280 ? 800 : 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async () => {
                const root = window.__coralStatic || '/static/'; await import(root + 'status_groups.js');
                const real = window.fetch; window.fetch = (u, o) => String(u?.url || u).includes('/api/team-artifacts?') ? Promise.resolve(new Response(JSON.stringify({ total: 1, artifacts: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })) : real(u, o);
                const m = window.__m; m.agents = {}; window.__rowStates = {};
                const entry = m.entry; m.entry = a => ({ ...entry.call(m, a), ...window.__rowStates[a.name] });
                const add = (name, fields) => { m.add(name, name[0], 2, { board_project: 'atlas', board_is_orchestrator: name === 'Orchestrator', sleeping: !!fields.sleeping, archived: !!fields.archived, display_name: name }); window.__rowStates[name] = { model: 'claude-opus-5-5', summary: 'Building the release', ...fields }; };
                add('Orchestrator', {});
                for (let n = 1; n <= 4; n++) add('Worker ' + n, { working: true, board_task: { id: n, title: 'Task ' + n } });
                add('Waiting', { waiting_for_input: true });
                for (let n = 1; n <= 4; n++) add('Asleep ' + n, { sleeping: true });
                add('Archived', { sleeping: true, archived: true });
                T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a));
                const needs = await import(root + 'inbox_sidebar.js'); await needs.refreshTeamNeedsCount('atlas', true); await needs.refreshTeamNeedsCount('atlas', true);
                T.render.renderLiveSessions(T.state.liveSessions);
                // #26468 owns the empty-first-render section collapse; this fixture opens the populated section.
                document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
                if (innerWidth < 640) await import(root + 'mobile.js').then(m => m.syncMobileAgentList());
            })()`);
            if (width === 1280) {
                await waitFor(`document.querySelector('.desktop-team-row')?.textContent.includes('1 needs you')`, 'desktop attention count', 5000, `document.querySelector('#live-sessions-list')?.textContent`);
                await ev(`document.querySelector('.desktop-team-fold').click(); true`); await ev(framesJs(4));
                const v = await ev(`(() => { const row = document.querySelector('.desktop-team-row'), p = row.querySelector('.desktop-team-pulse'), f = row.querySelector('.sleeping-summary-row:not(.archived-summary-row)'); return { text: p.textContent, clipped: p.scrollWidth > p.clientWidth + 1 || p.scrollHeight > p.clientHeight + 1, count: row.querySelector('.desktop-team-count').textContent, fold: f?.textContent.trim(), archived: row.textContent.includes('Archived') }; })()`);
                measurements.push({ viewport: width, ...v });
                await shot('1280-expanded-counts');
                if (v.clipped) problems.push('1280: desktop counts are clipped: ' + JSON.stringify(v));
                if (v.count !== '6' || !/1 needs you.*4 on a task/.test(v.text)) problems.push('1280: wrong counts: ' + JSON.stringify(v));
                // #27004: Teams puts the count after Sleeping. The fifth sleeping member is archived.
                if (v.fold !== 'Sleeping 4' || v.archived) problems.push('1280: Sleeping heading/archived exclusion: ' + JSON.stringify(v));
                await ev(`(() => { const m = window.__m; for (let n = 0; n < 22; n++) m.add('Filler ' + n, 'F', 2, { board_project: 'aaa-filler', sleeping: false, board_is_orchestrator: n === 0 }); T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a)); T.render.renderLiveSessions(T.state.liveSessions); document.querySelector('[data-on-click="desktop-team-fold"][data-team="aaa-filler"]').click(); document.querySelector('[data-on-click="desktop-team-fold"][data-team="atlas"]').click(); return true; })()`);
                await ev(`window.selectLiveSession('Asleep 4', 'claude', 'Asleep 4-id', 'local')`); await ev(framesJs(5));
                const jump = await ev(`(() => { const r = document.querySelector('#live-sessions-list .session-group-item.list-row-current'), b = r?.getBoundingClientRect(); return { visible: !!b && b.width > 0 && b.height > 0, inside: !!b && b.top >= 0 && b.bottom <= innerHeight }; })()`);
                await shot('1280-member-jump');
                if (!jump.visible || !jump.inside) problems.push('1280: jump does not reveal and scroll the member: ' + JSON.stringify(jump));
            } else {
                await waitFor(`document.querySelector('#mobile-session-list .pt-needs-inline')?.textContent === '1 needs you'`, 'phone attention count');
                const text = await ev(`document.querySelector('#mobile-session-list .desktop-team-row').textContent`); // the row says "1 needs you" on its top line (task #26888), then the counts
                if (!/1 needs you.*4 on a task/.test(text)) problems.push('390: phone signal line names what needs you and what is working: ' + text);
                await shot('390-team-counts');
                await ev(`(() => { const r = document.querySelector('#mobile-session-list .desktop-team-fold'); if (r.getAttribute('aria-expanded') !== 'true') r.click(); return true; })()`);
                await waitFor(`!!document.querySelector('#mobile-session-list .desktop-team-agents .session-group-item')`, 'the name opens the agents');
                // the Needs you group comes first (task #27984), so the first row is not the Orchestrator: open the Orchestrator, whose chat carries the team identity
                await ev(`[...document.querySelectorAll('#mobile-session-list .desktop-team-agents .session-group-item')].find(b => /Orchestrator/.test(b.textContent)).click(); true`);
                await waitFor(`!!document.querySelector('#phone-team-chat-identity')?.getClientRects().length`, 'phone team identity'); await ev(framesJs(4));
                const v = await ev(`(() => { const e = document.querySelector('#phone-team-chat-identity strong'), b = e.getBoundingClientRect(); return { name: e.textContent, width: b.width, clipped: e.scrollWidth > e.clientWidth + 1, counts: document.querySelector('#phone-team-chat-identity small').textContent, sideways: document.documentElement.scrollWidth > innerWidth }; })()`);
                measurements.push({ viewport: width, ...v });
                await shot('390-team-header');
                if (v.clipped || v.width < 55 || v.sideways) problems.push('390: short team name is squeezed: ' + JSON.stringify(v));
                if (!/4\/6 working/.test(v.counts)) problems.push('390: header counts include asleep agents: ' + JSON.stringify(v));
            }
        }
        console.log(JSON.stringify(measurements));
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS Teams asleep fold, whole desktop counts, matching phone counts/name, and member jump');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
