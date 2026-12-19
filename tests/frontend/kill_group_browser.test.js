// A folder group's Kill all kills exactly the agents that group shows (#3053):
// with Group by Team on, a folder group lists only standalone agents, so team
// members, workflow agents and archived agents that share the folder are never
// killed; with it off, the flat folder group includes its team members too (#16419).
// Kill all matches that list. Another server's folder of the same name is
// a different group. A workflow group kills its workflow's agents, and an active
// search narrows Kill all to the agents the search shows.
//
// Drives Chrome over CDP (chrome-remote-interface) through agent_view_harness.js; run_cdp_suites.mjs
// finds CDP suites by that name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');

const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, sleep, PRELOAD, install, reqs, clearReqs } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // phone Agents view exercises flat folder mode (#16419)

    // Every agent is in a folder named 'repo' except o1; ids are session ids.
    const AGENTS = `[
        ['s1', { sleeping: false }],
        ['s2', { sleeping: true }],
        ['t1', { sleeping: false, board_project: 'team-k' }],
        ['w1', { sleeping: false, workflow_name: 'wf-a' }],
        ['a1', { archived: true }],
        ['r1', { sleeping: false, server: 'qa-remote-1' }],
        ['o1', { sleeping: false }, 'other'],
    ]`;
    const seed = () => ev(`(() => {
        T.state.liveSessions = []; window.__m.agents = {};
        for (const [id, opts, name] of ${AGENTS}) window.__m.add(name || 'repo', 'K', 5, { ...opts, session_id: id });
        T.render.renderLiveSessions(T.state.liveSessions);
        window.syncMobileAgentList?.();
        return true;
    })()`);
    // Clicks the group's Kill all and confirms; returns the confirm text and the killed session ids.
    const killAll = async (group, root = '#live-sessions-list') => {
        await clearReqs();
        const found = await ev(`(() => {
            const b = [...document.querySelectorAll('${root} .overflow-menu-item')].find(x => x.getAttribute('onclick')?.includes("killGroup('${group}')") || (x.getAttribute('data-on-click') === 'group-kill' && x.dataset.group === ${JSON.stringify(group)}));
            if (!b) return false;
            b.click();
            return true;
        })()`);
        assert.ok(found, `Stop all for group ${group} is in its menu (${root})`);
        await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display !== 'none'`, 'confirm');
        const beforeLen = await ev(`T.state.liveSessions.length`);
        const message = await ev(`document.getElementById('confirm-modal-message').textContent`);
        await ev(`document.getElementById('confirm-modal-yes').click()`);
        await waitFor(`T.state.liveSessions.length < ${beforeLen}`, 'killed rows dropped', 5000);
        await sleep(100);
        const kills = (await reqs()).filter(r => r.kind === 'kill').map(r => ({ sid: JSON.parse(r.body).session_id, remote: r.remote }));
        return { message, kills };
    };
    const remaining = () => ev(`T.state.liveSessions.map(s => s.session_id).sort()`);

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await install();
        await ev(`localStorage.clear(); localStorage.setItem('coral-live-view-mode', 'chat'); true`);

        console.log('1. Desktop Teams: the Projects folder group kills its standalone agents only');
        await seed();
        let r = await killAll('repo');
        assert.deepEqual(r.kills.map(k => k.sid).sort(), ['s1', 's2'], `killed exactly the standalone agents shown in 'repo' (got ${JSON.stringify(r.kills)})`);
        assert.match(r.message, /Stop all 2 agents in/, `the confirm counts what will be killed: ${r.message}`);
        assert.deepEqual(await remaining(), ['a1', 'o1', 'r1', 't1', 'w1'], 'team, workflow, archived, remote and other-folder agents are untouched');
        await ev(`(() => { const b = document.querySelector('#live-sessions-list .desktop-team-fold'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
        assert.ok(await ev(`!!document.querySelector('#live-sessions-list li[data-session-id="t1"]')`), 'the team agent is still listed');
        console.log('   ✓ killed s1, s2; kept t1 (team), w1 (workflow), a1 (archived), r1 (remote), o1');

        console.log('2. Another server\'s folder of the same name is its own group');
        await seed();
        r = await killAll('@qa-remote-1/repo');
        assert.deepEqual(r.kills, [{ sid: 'r1', remote: 'qa-remote-1' }], `only the remote agent, through /api/remote (got ${JSON.stringify(r.kills)})`);
        assert.match(r.message, /Stop the 1 agent in/, `one agent: no plural: ${r.message}`);
        console.log('   ✓ remote repo: killed r1 only, via /api/remote/qa-remote-1');

        console.log('3. A workflow group kills its workflow\'s agents');
        await seed();
        r = await killAll('wf:wf-a');
        assert.deepEqual(r.kills.map(k => k.sid), ['w1'], `workflow group: w1 only (got ${JSON.stringify(r.kills)})`);
        console.log('   ✓ wf-a: killed w1 only');

        console.log('4. An active search narrows Kill all to what the search shows');
        await seed();
        await ev(`(() => { const row = T.state.liveSessions.find(s => s.session_id === 's1'); row.display_name = 'zeta-runner'; window.filterLiveAgents('zeta'); return true; })()`);
        const shownIds = await ev(`[...document.querySelectorAll('#live-sessions-list li[data-session-id]')].map(li => li.dataset.sessionId)`);
        r = await killAll('repo');
        assert.deepEqual(r.kills.map(k => k.sid).filter(id => !shownIds.includes(id)), [], `nothing hidden by the search is killed (shown ${JSON.stringify(shownIds)}, killed ${JSON.stringify(r.kills)})`);
        assert.deepEqual(r.kills.map(k => k.sid), ['s1'], `killed the matching standalone agent only (got ${JSON.stringify(r.kills)})`);
        await ev(`window.filterLiveAgents(''); true`);
        console.log('   ✓ search "zeta": killed s1 only');

        console.log('5. Desktop Teams with stale coral-group-by-team=false: Projects Stop all still never stops hidden team or workflow members (#27886)');
        await ev(`localStorage.setItem('coral-group-by-team', 'false'); true`);
        await seed();
        r = await killAll('repo');
        assert.deepEqual(r.kills.map(k => k.sid).sort(), ['s1', 's2'], `desktop Projects Stop all kills standalone agents only even with coral-group-by-team=false (got ${JSON.stringify(r.kills)})`);
        assert.match(r.message, /Stop all 2 agents in/, `confirm must not include hidden team members: ${r.message}`);
        assert.deepEqual(await remaining(), ['a1', 'o1', 'r1', 't1', 'w1'], 'hidden team and workflow agents remain untouched');
        console.log('   ✓ desktop Projects with stale coral-group-by-team=false: killed s1, s2 only; kept t1, w1');

        console.log('6. Phone 390 Group by Team off: flat folders include team members in Stop all (#16419)');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await install();
        await ev(`localStorage.setItem('coral-group-by-team', 'false'); true`);
        await seed();
        await waitFor(`!!document.querySelector('#mobile-session-list li[data-session-id="t1"]')`, 'phone flat folder shows team member', 5000);
        const nested = await ev(`(() => ({
            shown: !!document.querySelector('#mobile-session-list li[data-session-id="t1"]'),
            killTeam: !!document.querySelector('#mobile-session-list [onclick*="killBoard("], #mobile-session-list [data-on-click="team-kill"]'),
        }))()`);
        assert.ok(nested.shown, 'the team member is listed in phone folder mode');
        assert.equal(nested.killTeam, false, 'no nested team section remains');
        r = await killAll('repo', '#mobile-session-list');
        assert.deepEqual(r.kills.map(k => k.sid).sort(), ['s1', 's2', 't1', 'w1'], `phone folder Kill all: every shown agent in the folder (got ${JSON.stringify(r.kills)})`);
        assert.match(r.message, /Stop all 4 agents, including 1 team member in/, `the confirm counts what will be killed: ${r.message}`);
        assert.deepEqual(await remaining(), ['a1', 'o1', 'r1'], 'archived, remote and other-folder agents are untouched');
        console.log('   ✓ phone flat folder: killed s1, s2, t1, w1; kept a1, r1, o1');

        console.log('\nAll kill-group checks passed');
    } finally {
        await client.close();
    }
})().catch(err => {
    console.error(err);
    process.exit(1);
});
