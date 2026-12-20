// #27972: the task may be pending while Codex is working or asks the person.
// Its pending task must not replace the agent's live state with “queued”.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + require('./helpers/phone_agents_mode').SOURCE });
        for (const [width, height, mobile, list] of [[1280,800,false,'#live-sessions-list'],[390,844,true,'#mobile-session-list']]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-group-team','false');localStorage.setItem('coral-group-task','false');localStorage.setItem('coral-show-task','true');true`);
            for (const mode of ['working','question','idle']) {
                const row = { session_id:'codex-plan-status', name:'Orchestrator', agent_type:'codex', working_directory:'/tmp/codex-plan', board_project:'packing-team', working:mode==='working', awaiting_user:mode==='idle', waiting_for_input:mode==='question', waiting_kind:mode==='question'?'question':null, waiting_summary:mode==='question'?'Please approve this plan.':null, board_task:{id:72,status:'pending',title:'Build the packing list'} };
                await ev(`T.state.liveSessions=${JSON.stringify([row])};T.render.renderLiveSessions(T.state.liveSessions);true`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
                if (!mobile) await ev(`(() => { const b=document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]'); if(b && b.getAttribute('aria-expanded')!=='true') b.click(); return true; })()`);
                if (mobile) await ev(`import((window.__coralStatic||'/static/')+'mobile.js').then(m=>{m.syncMobileAgentList();return true;})`);
                const sel = `${list} .session-group-item[data-session-id="codex-plan-status"]`;
                await waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, `${width} ${mode} row`);
                const state = await ev(`(()=>{const r=document.querySelector(${JSON.stringify(sel)});return {key:r.dataset.state,aria:r.getAttribute('aria-label'),nameQueue:!!r.querySelector('.session-name-row > .status-queued'),task:r.querySelector('.session-task-line')?.textContent};})()`);
                assert.equal(state.key,mode==='question'?'needs_input':mode==='idle'?'your_turn':'working',JSON.stringify(state));
                if (mode!=='idle') assert.equal(state.nameQueue,false,`${width}: ${mode} must not be labelled queued: ${JSON.stringify(state)}`);
                assert.match(state.task,/#72Build the packing list/,'pending task stays attached');
                if (mode==='question') assert.match(state.aria,/Needs input.*question/i,'the row says it waits on a question');
            }
        }
        console.log('PASS Codex pending task does not hide working/question state, desktop and phone');
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
