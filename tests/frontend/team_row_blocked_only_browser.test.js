// #27118 (the Operator): a team's row wears the Needs you dot, bar and "N needs you" only while an agent is blocked on the person. A file in review is listed in Needs you and does not light the row.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const {client, Page, Emulation, ev, waitFor, PRELOAD, install} = await connect({phoneView: 'teams'});
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({source: PRELOAD});
        for (const width of [1280, 390]) {
            const phone = width < 640;
            await Emulation.setDeviceMetricsOverride({width, height: 844, deviceScaleFactor: 1, mobile: phone});
            await Page.navigate({url: BASE + '/'});
            await Page.loadEventFired();
            await install();
            // review-team has one file in review; ask-team's Lead Dev has a question posted to the person.
            await ev(`(() => {
                window.__asks = [];
                const f = window.fetch;
                window.fetch = (input, init) => {
                    const u = String(input?.url || input), json = body => Promise.resolve(new Response(JSON.stringify(body), {status: 200, headers: {'Content-Type': 'application/json'}}));
                    if (u.includes('/api/team-artifacts?')) return json(u.includes('team=review-team') ? {total: 1, artifacts: [{name: 'weekly-report.md'}]} : {total: 0, artifacts: []});
                    if (u.includes('/api/operator-asks')) return json(window.__asks);
                    return f(input, init);
                };
                localStorage.setItem('coral-desktop-agent-view', 'teams');
                localStorage.removeItem('coral-phone-agents-view');
                const m = window.__m;
                for (const id of Object.keys(m.agents)) delete m.agents[id];
                for (const team of ['review-team', 'ask-team'])
                    for (const [i, name] of ['Orchestrator', 'Lead Dev'].entries())
                        m.add(team + i, name, 3, {board_project: team, display_name: name, board_is_orchestrator: i === 0, sleeping: false});
                T.state.liveSessions = Object.values(m.agents).map(a => ({...m.entry(a), sleeping: false, working: false, waiting_for_input: false}));
                return true;
            })()`);
            await ev(`(async () => {
                window.__asks = [{board: 'ask-team', board_label: '', kind: 'ask', id: 7, asker: 'Lead Dev', text: 'Ship it?', at: new Date().toISOString(), buttons: []}];
                const base = window.__coralStatic || '/static/';
                await (await import(base + 'operator_asks.js')).refreshOperatorAsks(true);
                T.render.renderLiveSessions(T.state.liveSessions);
                if (innerWidth < 640) await (await import(base + 'mobile.js')).syncMobileAgentList();
                return true;
            })()`);
            const row = phone ? '.phone-team-row' : '.desktop-team-row';
            const read = `(() => Object.fromEntries([...document.querySelectorAll('${row}')].map(r => {
                const name = ['review-team', 'ask-team'].find(t => r.textContent.includes(t));
                return [name, {bar: r.classList.contains('needs-you'), rail: getComputedStyle(r).borderLeftColor, bg: getComputedStyle(r).backgroundColor, dot: !!r.querySelector('.phone-team-dot, .desktop-team-dot'), words: /needs you/.test(r.textContent)}];
            })))()`;
            await waitFor(`document.querySelectorAll('${row}').length === 2`, 'two team rows at ' + width, 5000);
            // The review count has arrived once the team page's own count says 1.
            await waitFor(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => { const k = T.state.liveSessions.find(s => s.board_project === 'review-team'); return m.teamNeedsCount(k.board_project).value === 1; })`, 'the review file is counted for the team page at ' + width, 5000);
            await waitFor(`${read}['ask-team']?.words`, 'the ask lights its team at ' + width, 5000);
            const rows = await ev(read);
            await shot('team-row-blocked-' + width);
            const look = ({rail, bg, ...rest}) => rest, clear = 'rgba(0, 0, 0, 0)';
            assert.ok(rows['ask-team'].rail === clear && rows['review-team'].rail === clear && rows['ask-team'].bg === rows['review-team'].bg, 'no amber bar or background on the marked row (task #27629) at ' + width + ' ' + JSON.stringify(rows));
            assert.deepEqual(look(rows['ask-team']), {bar: true, dot: false, words: true}, 'an open question marks the row with the words only: no dot, no amber bar or background (task #27629) at ' + width);
            assert.deepEqual(look(rows['review-team']), {bar: false, dot: false, words: false}, 'a file in review does not mark the row at ' + width);
        }
        console.log('PASS: a team row marks Needs you only for a blocked agent');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
