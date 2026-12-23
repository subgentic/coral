// Task #26782 (found while testing task #26727): the phone's Teams home knew only Working and Ready, so a solo agent asking a question said "○ Ready", and the team sheet said "Ready ›" for a teammate that was asking.
// Both now say the desktop row's state (session_state.js): Needs input · Question, Needs input · Permission, Stuck, Sleeping; Ready stays Ready, Working stays Working. The cards and sheet rows stay the size of any other.
// Stubbed rows through the harness, as agent_turn_failed_browser.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Ship the release plan', model: 'claude-opus-5-5', branch: 'main', repo_name: 'coral', working_directory: '/work/coral-project', context_pct: 10, working: false, waiting_for_input: false, not_started: false, stuck: false, sleeping: false, awaiting_user: false, done: false, board_project: '', board_unread: 0 }, o);
    const team = o => base(Object.assign({ board_project: 'phone-states-team' }, o));
    const ROWS = [
        base({ session_id: 's1', display_name: 'Asker', awaiting_user: true, waiting_for_input: true, waiting_kind: 'question', working: true }),
        base({ session_id: 's2', display_name: 'Permit', waiting_for_input: true, waiting_kind: 'permission' }),
        base({ session_id: 's3', display_name: 'Busy', working: true }),
        base({ session_id: 's4', display_name: 'Fine', awaiting_user: true }),
        base({ session_id: 's5', display_name: 'Stucky', stuck: true }),
        team({ session_id: 't1', display_name: 'Orchestrator', board_is_orchestrator: true, awaiting_user: true }),
        team({ session_id: 't2', display_name: 'Team Asker', waiting_for_input: true, waiting_kind: 'question' }),
        team({ session_id: 't3', display_name: 'Team Busy', working: true }),
        team({ session_id: 't4', display_name: 'Team Fine', awaiting_user: true }),
    ];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await ev(`(async () => { T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await waitFor(`!!document.querySelector('#mobile-session-list .session-group-item[data-session-id="s5"]')`, '390: the phone\'s solo cards', 6000);
        const card = id => `(() => { const b = document.querySelector('#mobile-session-list .session-group-item[data-session-id="${id}"]'); if (!b) return null; const q = b.getBoundingClientRect(), p = b.querySelector('.session-status-line'); return { pulse: p.textContent.trim(), working: b.dataset.state === 'working', h: Math.round(((m => { if (!m) return b.getBoundingClientRect().height; m.style.display = 'none'; const hh = b.getBoundingClientRect().height; m.style.display = ''; return hh; })(b.querySelector('.session-meta-line')))), w: Math.round(q.width) }; })()`;
        const c = await ev('({' + ['s1', 's2', 's3', 's4', 's5'].map(id => id + ': ' + card(id)).join(',') + '})'); // all five in one read: the list's thin scrollbar can appear between two reads and take 3 px of every card's width (the A1 team rows are taller, task #27667)
        assert.equal(c.s1.pulse, 'Needs input · Question', `an agent asking a question says so, not Ready (and not Working): ${JSON.stringify(c.s1)}`);
        assert.equal(c.s1.working, false, 'an asking agent does not wear the working colour');
        assert.equal(c.s2.pulse, 'Needs input · Permission', `a permission prompt says so: ${JSON.stringify(c.s2)}`);
        assert.equal(c.s3.pulse, 'Working', `a working agent is still Working: ${JSON.stringify(c.s3)}`);
        assert.equal(c.s3.working, true, 'and wears the working colour');
        assert.equal(c.s4.pulse, 'Ready for input', `a turn that ended is still Ready: ${JSON.stringify(c.s4)}`);
        assert.equal(c.s5.pulse, 'Stuck', `a stuck agent says Stuck: ${JSON.stringify(c.s5)}`);
        for (const id of ['s1', 's2', 's3', 's5']) assert.deepEqual([c[id].h, c[id].w], [c.s4.h, c.s4.w], `card ${id} is the size of any other: ${JSON.stringify(c[id])} vs ${JSON.stringify(c.s4)}`);
        assert.ok(await ev(`document.documentElement.scrollWidth <= innerWidth`), 'nothing runs past the screen');
        await shot('phone_agent_states_cards_390');

        // The team sheet (the roster in the team chat's header): each teammate's state in the desktop row's short word.
        await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'phone_teams.js'); m.syncPhoneTeamHeader(T.state.liveSessions.find(s => s.session_id === 't1')); document.querySelector('[data-phone-team-roster]').click(); return true; })()`);
        await waitFor(`document.querySelectorAll('.phone-team-sheet-agent').length === 4`, 'the team sheet with its four agents', 6000);
        const sheet = await ev(`(() => { const out = {}; for (const b of document.querySelectorAll('.phone-team-sheet-agent')) { const q = b.getBoundingClientRect(); out[b.dataset.sessionId] = { state: b.querySelector('.phone-team-agent-state').textContent.trim(), h: Math.round(q.height), right: Math.round(q.right) }; } return out; })()`);
        assert.equal(sheet.t1.state, 'Open', `the Orchestrator's row opens its chat: ${JSON.stringify(sheet.t1)}`);
        assert.equal(sheet.t2.state, 'Needs input ›', `a teammate asking a question says Needs input, not Ready: ${JSON.stringify(sheet.t2)}`);
        assert.equal(sheet.t3.state, 'Working ›', `a working teammate is Working: ${JSON.stringify(sheet.t3)}`);
        assert.equal(sheet.t4.state, 'Ready ›', `a teammate whose turn ended is Ready: ${JSON.stringify(sheet.t4)}`);
        assert.equal(sheet.t2.h, sheet.t4.h, `the asking row is the height of any other (${sheet.t2.h} vs ${sheet.t4.h})`);
        assert.ok(sheet.t2.right <= 390, `the asking row stays on the screen: ${sheet.t2.right}`);
        await shot('phone_agent_states_sheet_390');
        console.log('PASS phone_agent_states: the phone\'s cards and team sheet say the desktop row\'s state (an agent asking says Needs input, not Ready)');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
