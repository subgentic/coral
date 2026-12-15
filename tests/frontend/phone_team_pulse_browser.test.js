// #26792: a team's phone card names an asking member's state, ahead of Working/Ready.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    const shot = require('./helpers/browser_shot')(Page);
    const row = (id, extra = {}) => ({ session_id: id, name: id, display_name: id, agent_type: 'claude', board_project: id, board_is_orchestrator: true, summary: 'Review the release plan', working: false, waiting_for_input: false, awaiting_user: false, sleeping: false, stuck: false, ...extra });
    const rows = [row('question-team', { waiting_for_input: true, waiting_kind: 'question', working: true }), row('ready-team', { awaiting_user: true }), row('working-team', { working: true }), row('permission-team', { waiting_for_input: true, waiting_kind: 'permission' }), row('idle-team'), row('your-turn-team', {awaiting_user:true}), row('compacting-team', { compacting: true, working: true }), row('question-worker', { board_project: 'ready-team', board_is_orchestrator: false, waiting_for_input: true, waiting_kind: 'question' })];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await ev(`(async () => { T.state.liveSessions=${JSON.stringify(rows)}; T.render.renderLiveSessions(T.state.liveSessions); await import((window.__coralStatic||'/static/')+'team_activity.js'); const m=await import((window.__coralStatic||'/static/')+'phone_teams.js'); m.syncPhoneTeams(); return true; })()`);
        await waitFor(`document.querySelectorAll('.phone-team-row').length===7 && !document.querySelector('.phone-team-pulse').textContent.includes('Loading')`, 'seven Teams cards with loaded pulses', 10000);
        await shot('phone-team-pulse-390');
        const cards = await ev(`(() => Object.fromEntries([...document.querySelectorAll('.phone-team-row')].map(b=>{const p=b.querySelector('.phone-team-pulse'),r=b.getBoundingClientRect();return [b.querySelector('strong').textContent,{text:p.textContent.trim(),working:!!p.querySelector('.pt-working-count'),height:r.height,width:r.width}]})))()`);
        for (const id of ['question-team', 'ready-team']) {
            assert.match(cards[id].text, /^! Needs input · Question/, id+' names the asking member, including a non-lead');
            assert.equal(cards[id].working, false, id+' does not use working colour');
        }
        assert.match(cards['permission-team'].text, /^! Needs input · Permission/);
        for (const id of ['working-team', 'compacting-team']) { assert.match(cards[id].text, /^\d+\/\d+ working/); assert.equal(cards[id].working, true); }
        assert.match(cards['idle-team'].text, /^0\/\d+ working/, 'a ready team says its counts, its idle ring says the rest (task #26888)');
        assert.match(cards['your-turn-team'].text, /^0\/\d+ working/);
        assert.match(cards['question-team'].text, /0\/1 working · 0 ready/, 'asking is not counted as Working or Ready');
        assert.equal(cards['question-team'].height, cards['idle-team'].height, 'asking card keeps the standard height');
        assert.equal(cards['question-team'].width, cards['idle-team'].width, 'asking card keeps the standard width');
        assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth`), 'no horizontal overflow at 390');
        console.log('phone_team_pulse: question/permission, non-lead priority, Working/compacting, Ready and card sizing PASS');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
