// A sidebar group header counts the agents it shows as rows (task #22328, the Operator from a shot: "No task 54" over 6 rows and "48 sleeping agents"; "Lets just count only the awake agents").
// Agents folded into the "N sleeping agents" line are not counted; one asleep with a chip that needs a hand (here Ended) is a row and is counted. The fold line keeps its own count. Team, Task and
// Status and Computer headers, at 1280 and 390 px. And an Ended agent's mark is a plain grey ring, not the dotted one (it read as a spinner). Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, list] of [[1280, 800, false, '#live-sessions-list'], [390, 844, true, '#mobile-session-list']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            const draw = async (team, task) => {
                await ev(`(() => { localStorage.setItem('coral-group-team', '${team}'); localStorage.setItem('coral-group-task', '${task}'); const m = window.__m; for (const id of Object.keys(m.agents)) delete m.agents[id];
                    m.add('awake-one', 'A', 2, { sleeping: false, board_project: 'count-team', board_is_orchestrator: false });
                    m.add('ended-one', 'E', 2, { sleeping: true, sleep_reason: 'agent_exited', board_project: 'count-team', board_is_orchestrator: false });
                    for (const n of ['nap-1', 'nap-2', 'nap-3', 'nap-4']) m.add(n, 'N', 2, { sleeping: true, board_project: 'count-team', board_is_orchestrator: false });
                    T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a)); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
                if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
                await waitFor(`!!document.querySelector('${list} .session-group-item[data-session-id="ended-one-id"]')`, `${w}: the rows (team ${team}, task ${task})`, 6000);
                await ev(framesJs(4));
            };
            const heads = () => ev(`[...document.querySelectorAll('${list} :is(.board-card-header, .status-sub, .status-head) ')].filter(e => e.getClientRects().length).map(e => [(e.querySelector('.group-name-text, .status-name') || {}).textContent?.trim(), Number(e.querySelector('.session-group-count')?.textContent)])`);
            const fold = () => ev(`(() => { const f = document.querySelector('${list} .sleeping-summary-row:not(.archived-summary-row)'); return f ? f.textContent.replace(/\\s+/g, ' ').trim() : ''; })()`);

            // Team, no Task box: the team's header counts its two rows (the awake agent and the Ended one), not the four folded asleep
            await draw(true, false);
            let hs = await heads();
            assert.deepEqual(hs.find(x => /count-team/.test(x[0] || '')), ['count-team', 2], `${w} Team: the header counts the rows ` + JSON.stringify(hs));
            assert.match(await fold(), /^4 sleeping agents/, `${w} Team: the fold line keeps its own count`);

            // Team and Task: "No task" counts the same two
            await draw(true, true);
            hs = await heads();
            assert.deepEqual(hs.find(x => x[0] === 'No task'), ['No task', 2], `${w} Task: No task counts the rows ` + JSON.stringify(hs));
            assert.match(await fold(), /^4 sleeping agents/, `${w} Task: the fold line keeps its own count`);

            // no grouping: the Status groups count only the agents awake or asking for a hand
            await draw(false, false);
            hs = await heads();
            const total = hs.reduce((n, x) => n + (x[1] || 0), 0);
            assert.equal(total, 2, `${w} Status: the headers count the awake agent and the Ended one, not the four asleep ` + JSON.stringify(hs));

            // the Ended agent's mark: a solid grey ring; an agent asleep keeps the dotted one
            await draw(true, false);
            const marks = await ev(`(() => { const st = id => { const d = document.querySelector('${list} .session-group-item[data-session-id="' + id + '"] .session-dot'); const cs = getComputedStyle(d); return { style: cs.borderTopStyle, width: cs.borderTopWidth, anim: cs.animationName, shown: cs.visibility !== 'hidden' }; };
                return { ended: st('ended-one-id'), awake: st('awake-one-id') }; })()`);
            assert.deepEqual(marks.ended, { style: 'solid', width: mobile ? '3px' : '2px', anim: 'none', shown: true }, /* a phone card's dot has a 3 px solid edge in the card's colour, on the avatar's corner (task #24652) */ `${w}: the Ended mark is a plain ring that does not move ` + JSON.stringify(marks));
            await ev(`(() => { const b = document.querySelector('${list} .sleeping-summary-row:not(.archived-summary-row) .row-btn, ${list} .sleeping-summary-row:not(.archived-summary-row)'); b.click(); return true; })()`);
            await waitFor(`!!document.querySelector('${list} .session-group-item[data-session-id="nap-1-id"] .session-dot')`, `${w}: the asleep rows open`, 6000);
            const napStyle = await ev(`getComputedStyle(document.querySelector('${list} .session-group-item[data-session-id="nap-1-id"] .session-dot')).borderTopStyle`);
            assert.equal(napStyle, 'dotted', `${w}: an agent asleep keeps the dotted ring`);
            // the Computer box: a computer's header counts its agents awake too (the Orchestrator on task #22328: every header matches)
            await ev(`(() => { T.state.hub = true; T.state.servers = [{ id: 'srv-b', label: 'bench', status: 'online', update: 'current' }]; localStorage.setItem('coral-group-computer', 'true'); localStorage.setItem('coral-group-team', 'false'); localStorage.setItem('coral-group-task', 'false');
                const m = window.__m; for (const id of Object.keys(m.agents)) delete m.agents[id];
                m.add('here-one', 'H', 2, { sleeping: false });
                m.add('b-awake', 'A', 2, { sleeping: false, server: 'srv-b' }); m.add('b-ended', 'E', 2, { sleeping: true, sleep_reason: 'agent_exited', server: 'srv-b' });
                for (const n of ['b-nap-1', 'b-nap-2', 'b-nap-3', 'b-nap-4']) m.add(n, 'N', 2, { sleeping: true, server: 'srv-b' });
                T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a)); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
            await waitFor(`!!document.querySelector('${list} li.server-group-header[data-server-group="srv-b"] .session-group-count')`, `${w}: the computer headers`, 6000);
            const comp = await ev(`document.querySelector('${list} li.server-group-header[data-server-group="srv-b"] .session-group-count').textContent`);
            assert.equal(comp, '2', `${w} Computer: the computer's header counts its agent awake and the Ended one, not the four asleep`);
            await ev(`localStorage.removeItem('coral-group-computer'); T.state.servers = []; true`);
            await ev(`localStorage.removeItem('coral-sleeping-expanded:count-team'); localStorage.removeItem('coral-group-team'); localStorage.removeItem('coral-group-task'); true`);
            console.log(`ok ${w}`);
        }
        console.log('PASS a group header counts its rows (awake or needing a hand), the fold keeps its count, and an Ended agent has a plain ring');
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
