// #27129 (the Operator): a team of another computer whose agents are all asleep sits in the asleep fold, as a local one does. The remote rows carry only fields a Coral Hub passes on
// (no sleep_reason, no last_message).
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const {client, Page, Emulation, ev, waitFor, PRELOAD, install} = await connect({phoneView: 'teams'});
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({source: PRELOAD});
        for (const [width, view] of [[1280, 'teams'], [1280, 'agents'], [390, 'teams']]) {
            const phone = width < 640, at = `${view} view at ${width}`;
            await Emulation.setDeviceMetricsOverride({width, height: 844, deviceScaleFactor: 1, mobile: phone});
            await Page.navigate({url: BASE + '/'});
            await Page.loadEventFired();
            await install();
            const set = async napping => ev(`(async () => {
                localStorage.setItem('coral-desktop-agent-view', '${view}');
                localStorage.removeItem('coral-phone-agents-view');
                localStorage.removeItem('coral-teams-show-all');
                const row = (server, team, i, sleeping) => ({server, session_id: server + team + i, name: team + i, agent_type: 'claude', display_name: i ? 'Lead Dev' : 'Orchestrator', board_project: team,
                    board_is_orchestrator: !i, sleeping, working: false, waiting_for_input: false, board_unread: 0, stale: false, status: sleeping ? 'Sleeping' : 'Idle'});
                T.state.servers = [{id: 'r1', name: 'studio', status: 'online'}];
                window._coralSetLiveSessions([row('local', 'here-team', 0, false), row('local', 'here-team', 1, false), row('r1', 'far-team', 0, ${napping}), row('r1', 'far-team', 1, ${napping})]);
                if (innerWidth < 640) await (await import((window.__coralStatic || '/static/') + 'mobile.js')).syncMobileAgentList();
                return true;
            })()`);
            const list = phone ? '#mobile-agent-list' : '#live-sessions-list';
            const state = `(() => { const l = document.querySelector('${list}'), t = l?.textContent || '', fold = l?.querySelector('[data-on-click="teams-show-all"]');
                return {far: /far-team/.test(t), here: /here-team/.test(t), fold: fold ? fold.textContent.trim() : ''}; })()`;
            await set(false);
            await waitFor(`${state}.far && ${state}.here`, 'both teams while awake: ' + at, 8000);
            await set(true); // it goes to sleep while the list is on screen
            await waitFor(`${state}.fold === '1 asleep team'`, 'the fold row: ' + at, 8000);
            await shot(`remote-asleep-${view}-${width}`);
            assert.deepEqual(await ev(state), {far: false, here: true, fold: '1 asleep team'}, 'an asleep remote team is folded: ' + at);
            await ev(`document.querySelector('${list} [data-on-click="teams-show-all"]').click(); true`);
            await waitFor(`${state}.far`, 'Show lists the asleep remote team: ' + at, 5000);
            await set(false);
            await waitFor(`${state}.far && ${state}.fold === ''`, 'a woken remote team is back and the fold is gone: ' + at, 5000);
        }
        console.log('PASS: an asleep team of another computer is folded');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
