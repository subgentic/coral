// #26792: a team's phone card names an asking member's state, ahead of Working/Ready.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    const shot = require('./helpers/browser_shot')(Page);
    const row = (id, extra = {}) => ({ session_id: id, name: id, display_name: id, agent_type: 'claude', board_project: id, board_is_orchestrator: true, summary: 'Review the release plan', working: false, waiting_for_input: false, awaiting_user: false, sleeping: false, stuck: false, ...extra });
    const rows = [row('question-team', { waiting_for_input: true, waiting_kind: 'question', working: true }), row('ready-team', { awaiting_user: true }), row('working-team', { working: true }), row('permission-team', { waiting_for_input: true, waiting_kind: 'permission' }), row('idle-team'), row('your-turn-team', {awaiting_user:true}), row('compacting-team', { compacting: true, working: true }), row('question-worker', { board_project: 'ready-team', board_is_orchestrator: false, waiting_for_input: true, waiting_kind: 'question' })];
    rows.push(row('task-priority-lead', {board_project:'task-priority-team', board_task:{id:812,title:'Review release',status:'in_progress'}, working:true}), row('task-priority-worker', {board_project:'task-priority-team',board_is_orchestrator:false,board_task:{id:816,title:'Check headers',status:'in_progress'},working:true}), row('task-priority-ask', {board_project:'task-priority-team',board_is_orchestrator:false,waiting_for_input:true,waiting_kind:'question'}));
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await require('./helpers/wait').coralReady(ev, 'startup', 'liveListLoaded', 'settings');
        // Shared Teams counts the authoritative inbox. This fixture exercises
        // waiting-session rows, with no additional posted Operator questions.
        await ev(`(() => { const asks=[];
            const prior=window.fetch.bind(window);window.fetch=(u,o)=>String(u)==='/api/operator-asks'?Promise.resolve(new Response(JSON.stringify(asks),{status:200,headers:{'Content-Type':'application/json'}})):prior(u,o);return true;})()`);
        await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>true)`);
        await ev(`(async () => { T.state.liveSessions=${JSON.stringify(rows)}; T.render.renderLiveSessions(T.state.liveSessions); await import((window.__coralStatic||'/static/')+'team_activity.js'); const m=await import((window.__coralStatic||'/static/')+'phone_teams.js'); m.syncPhoneTeams(); return true; })()`);
        await ev(`(async()=>{const base=window.__coralStatic||'/static/';const {importOnce}=await import(base+'import_once.js');await importOnce('./inbox_sidebar.js');await importOnce('./team_needs.js');await (await importOnce('./operator_asks.js')).refreshOperatorAsks(true);(await import(base+'mobile.js')).syncMobileAgentList();return true;})()`);
        await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row').length===8 && !document.querySelector('.desktop-team-pulse').textContent.includes('Loading')`, 'eight Teams cards with loaded pulses', 10000);
        await shot('phone-team-pulse-390');
        const cards = await ev(`(() => Object.fromEntries([...document.querySelectorAll('#mobile-session-list .desktop-team-row')].map(b=>{const p=b.querySelector('.desktop-team-pulse'),r=b.getBoundingClientRect();return [b.querySelector('strong').textContent,{text:p.textContent.trim(),working:p.firstElementChild?.classList.contains('pt-working-count') || false,height:r.height,width:r.width}]})))()`);
        assert.equal(cards['task-priority-team'].text, '1 needs you · 2 on a task', 'Operator-approved task count replaces working count when tasks exist');
        // Task #27667 (the approved Calm Tree list): line 2 is the signal only: "N needs you" (an asking member counts), "M working", else "Idle".
        for (const id of ['question-team', 'ready-team', 'permission-team']) {
            assert.match(cards[id].text, /^1 needs you/, id+' says it needs you, whichever member asks');
            assert.equal(cards[id].working, false, id+' does not use working colour');
        }
        for (const id of ['working-team', 'compacting-team']) { assert.match(cards[id].text, /^\d+ working$/); assert.equal(cards[id].working, true); }
        assert.equal(cards['idle-team'].text, 'Idle', 'a calm team says Idle');
        assert.equal(cards['your-turn-team'].text, 'Idle');
        assert.equal(cards['question-team'].height, cards['idle-team'].height, 'asking card keeps the standard height');
        assert.equal(cards['question-team'].width, cards['idle-team'].width, 'asking card keeps the standard width');
        assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth`), 'no horizontal overflow at 390');
        console.log('phone_team_pulse: question/permission, non-lead priority, Working/compacting, Ready and card sizing PASS');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
