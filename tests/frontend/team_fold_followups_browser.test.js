// Task #27901 (QA Reviewer 2's SHOULDs on #27870 and #27878). (1) A team click that selects the agent already selected left its quiet mark set, since only the reveal clears it and the
// reveal runs on a selection change: a later jump to that agent from search or a notification then did not reveal its team. (2) On a Mac, Ctrl+click is the context-menu click with
// button 0: the team name's pointerdown opened the team's lead, so Ctrl+click selected an agent instead of only opening the menu. 1280, the Teams view. Isolated dev server, stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const { foldTeams, team, isOpenJs, selectedJs, redrawJs } = require('./helpers/teams_fold_setup');
(async () => {
    const h = await connect(), { client, ev, waitFor } = h;
    const jump = name => ev(`(() => { const s = T.state.liveSessions.find(x => x.display_name === '${name}'); window.selectLiveSession(s.name, s.agent_type, s.session_id || '', s.server || ''); return true; })()`);
    const nameClick = t => ev(`(${team(t)}.querySelector('[data-on-click="desktop-team-open"]').click(), true)`);
    try {
        await foldTeams(h);
        // (1) docs-team (no Orchestrator): a name click opens Tech Writer, folded; a second name click selects Tech Writer again
        await nameClick('docs-team');
        await waitFor(`${selectedJs} === 'Tech Writer'`, 'the docs-team click opens Tech Writer', 4000);
        await ev(framesJs(3)); await nameClick('docs-team'); await ev(framesJs(3)); await ev(redrawJs); await ev(framesJs(3));
        assert.equal(await ev(isOpenJs('docs-team')), false, 'a second team click on the selected agent leaves docs-team folded');
        // jump to Alpha Dev, then back to Tech Writer, as search or a notification does: the jump reveals docs-team
        await jump('Alpha Dev'); await waitFor(`${selectedJs} === 'Alpha Dev'`, 'Alpha Dev is selected', 4000);
        await waitFor(isOpenJs('alpha-team'), 'the jump to Alpha Dev opens alpha-team', 4000);
        await jump('Tech Writer'); await waitFor(`${selectedJs} === 'Tech Writer'`, 'Tech Writer is selected again', 4000);
        await ev(framesJs(3));
        assert.equal(await ev(isOpenJs('docs-team')), true, 'a jump to the agent a repeated team click selected still reveals its team');
        // (2) Ctrl held at pointerdown on alpha-team's name (a Mac context-menu click): nothing is opened or selected
        await jump('Doc Two'); await waitFor(`${selectedJs} === 'Doc Two'`, 'Doc Two is selected', 4000); await ev(framesJs(3));
        const at = await ev(`(() => { const r = ${team('alpha-team')}.querySelector('[data-on-click="desktop-team-open"]').getBoundingClientRect(); return { x: r.left + 12, y: r.top + r.height / 2 }; })()`);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x, y: at.y });
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1, modifiers: 2 });
        await ev(framesJs(3));
        const after = await ev(selectedJs);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600, buttons: 1, modifiers: 2 }); // released away from the row: no click
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: 900, y: 600, button: 'left', buttons: 0, clickCount: 1, modifiers: 2 });
        assert.equal(after, 'Doc Two', 'a Ctrl-held press on a team name does not open the team\'s lead');
        // a plain press still opens it on pointerdown (task #27878)
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x, y: at.y });
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 });
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 1 });
        await waitFor(`${selectedJs} === 'Orchestrator'`, 'a plain click on alpha-team opens its Orchestrator', 4000);
    } finally { await client.close(); }
    console.log('PASS Teams view: a repeated team click leaves no quiet mark behind, and a Ctrl-held press on a team name opens nothing');
})().catch(e => { console.error(e); process.exit(1); });
