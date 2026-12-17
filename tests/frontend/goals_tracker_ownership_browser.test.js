// #27073 review: a team Goals tracker must not retire the retained Inbox tracker.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');
(async () => {
    const { client, Page, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => {
            const m = await import((window.__coralStatic || '/static/') + 'goal_decisions.js');
            window.__goals = Array.from({length: 48}, (_, i) => ({id:i+1, board_id:'tracker-team',title:'Retained goal '+(i+1),state:'active',outcome:'Original outcome'}));
            const opts = {teamOf:g=>g.board_id,openGoal(){},openTeam(){},openFile(){}};
            window.__trackerModule = m; window.__trackerOpts = opts;
            window.__inboxTracker = m.goalTracker({...opts, goals:window.__goals});
            document.body.append(window.__inboxTracker); return true;
        })()`);
        await waitFor(`window.__inboxTracker.querySelectorAll('.goal-decision-head').length === 48`, 'Inbox goals finish building');
        await ev(`(() => {
            window.__inboxTracker.hidden = true;
            window.__teamTracker = window.__trackerModule.goalTracker({...window.__trackerOpts, goals:[window.__goals[0]],teamPage:true});
            document.body.append(window.__teamTracker);
            window.__teamTracker.remove(); window.__inboxTracker.hidden = false;
            window.__goals = window.__goals.map((g,i)=>i ? g : {...g,title:'Renamed after visiting team',outcome:'Updated outcome',rollup:{done:2,total:3}});
            window.__updated = window.__trackerModule.updateGoalTracker(window.__goals); return true;
        })()`);
        assert.equal(await ev(`window.__updated`), true, 'returning from the team tracker can patch the retained Inbox');
        await waitFor(`window.__inboxTracker.textContent.includes('Renamed after visiting team')`, 'renamed goal appears without changing folder or filter');
        assert.equal(await ev(`window.__teamTracker.textContent.includes('Renamed after visiting team')`), false, 'Inbox facts do not patch the retired team tracker');
    } finally { await client.close(); }
    console.log('goals_tracker_ownership_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
