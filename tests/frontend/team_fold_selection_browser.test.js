// Task #27870 R1 (Gemini Beta Tester's v2.1.53 re-walk): (a) with a worker selected, the team's chevron took two clicks to fold it, because the reveal of a newly selected worker re-opened the
// team on the fold's own redraw; (b) a click on the name of a folded team with no Orchestrator opened its first awake agent and the reveal then expanded the team, against the Operator's rule
// (#27857) that a team click never expands. A fold now sticks and a team click never expands; a jump from elsewhere (here a direct selection, as search and notifications do) still reveals.
// 1280, the Teams view. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const { foldTeams, team, isOpenJs, selectedJs, redrawJs } = require('./helpers/teams_fold_setup');
(async () => {
    const h = await connect(), { client, ev, waitFor } = h;
    try {
        await foldTeams(h);
        // (a) open alpha-team with its chevron, select the worker, fold it once
        await ev(`(${team('alpha-team')}.querySelector('[data-on-click="desktop-team-fold"]').click(), true)`);
        await waitFor(isOpenJs('alpha-team'), 'the chevron opens alpha-team', 4000);
        await ev(`([...${team('alpha-team')}.querySelectorAll('li.session-group-item[data-session-id]')].find(r => r.textContent.includes('Alpha Dev')).click(), true)`);
        await waitFor(`${selectedJs} === 'Alpha Dev'`, 'Alpha Dev is selected', 4000);
        await ev(`(${team('alpha-team')}.querySelector('[data-on-click="desktop-team-fold"]').click(), true)`);
        await ev(framesJs(3));
        assert.equal(await ev(isOpenJs('alpha-team')), false, 'one chevron click folds alpha-team while its worker is selected');
        await ev(redrawJs); await ev(framesJs(3));
        assert.equal(await ev(isOpenJs('alpha-team')), false, 'the fold sticks through a redraw');
        assert.equal(await ev(`${team('alpha-team')}.querySelector('[data-on-click="desktop-team-fold"]').getAttribute('aria-expanded')`), 'false', 'the chevron says folded');
        // (b) a click on the folded docs-team, which has no Orchestrator, opens Tech Writer and leaves the team folded
        await ev(`(${team('docs-team')}.querySelector('[data-on-click="desktop-team-open"]').click(), true)`);
        await waitFor(`${selectedJs} === 'Tech Writer'`, 'the docs-team click opens its first awake agent', 4000);
        await ev(framesJs(3)); await ev(redrawJs); await ev(framesJs(3));
        assert.equal(await ev(isOpenJs('docs-team')), false, 'a team click never expands a team, one with no Orchestrator included');
        // a jump from elsewhere still reveals its team: select Doc Two directly, as search or a notification does
        await ev(`(() => { const s = T.state.liveSessions.find(x => x.display_name === 'Doc Two'); window.selectLiveSession(s.name, s.agent_type, s.session_id || '', s.server || ''); return true; })()`);
        await waitFor(`${selectedJs} === 'Doc Two'`, 'Doc Two is selected', 4000);
        await waitFor(isOpenJs('docs-team'), 'a jump to Doc Two opens docs-team', 4000);
    } finally { await client.close(); }
    console.log('PASS Teams view: one chevron click folds a team whose worker is selected, a team click never expands (no Orchestrator included), a jump still reveals');
})().catch(e => { console.error(e); process.exit(1); });
