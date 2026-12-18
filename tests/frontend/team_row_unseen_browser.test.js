// #27118, #27631 (the Operator): a team's row is marked (its needs-you class and "N needs you") only while an agent is blocked on the person; since #27629 the words alone show it, with no dot. A file in review is listed in Needs you and does not light the row.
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
                return [name, {marked: r.classList.contains('needs-you'), dot: !!r.querySelector('${phone ? '.phone-team-dot' : '.desktop-team-dot'}'), words: /needs you/.test(r.textContent)}];
            })))()`;
            await waitFor(`document.querySelectorAll('${row}').length === 2`, 'two team rows at ' + width, 5000);
            // The review count has arrived once the team page's own count says 1.
            await waitFor(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => { const k = T.state.liveSessions.find(s => s.board_project === 'review-team'); return m.teamNeedsCount(k.board_project).value === 1; })`, 'the review file is counted for the team page at ' + width, 5000);
            await waitFor(`${read}['ask-team']?.words`, 'the ask lights its team at ' + width, 5000);
            const rows = await ev(read);
            assert.deepEqual(rows['ask-team'], {marked: true, dot: false, words: true}, 'an unseen question marks the row at ' + width);
            // Open it (the Needs you list marks it seen): the row stops saying it, no reload.
            await ev(`(async () => { const base = window.__coralStatic || '/static/'; const m = await import(base + 'inbox_sidebar.js'), q = await import(base + 'needs_question_read.js'); for (const r of m.teamBlockedRows('ask-team')) q.markQuestionRead(r); return true; })()`);
            await waitFor(`!${read}['ask-team']?.words`, 'the seen question leaves the row at ' + width, 5000);
            assert.deepEqual((await ev(read))['ask-team'], {marked: false, dot: false, words: false}, 'a seen question no longer marks the row at ' + width);
            // The question is still in the team's Needs you list: seen, so dimmed, with its answer actions.
            await ev(`window.openTeamPage('ask-team', { tab: 'needs' })`);
            await waitFor(`document.querySelector('.needs-ledger .nl-row.ir-seen')`, 'the seen question stays listed, dimmed, at ' + width, 8000);
            const dim = await ev(`(() => { const r = document.querySelector('.needs-ledger .nl-row.ir-seen'); return { opacity: Number(getComputedStyle(r).opacity), unseen: document.querySelectorAll('.needs-ledger .nl-row.ir-unread').length, actions: r.querySelectorAll('button').length }; })()`);
            assert.ok(dim.opacity < 1 && dim.unseen === 0 && dim.actions > 0, 'seen row dimmed with its actions at ' + width + ': ' + JSON.stringify(dim));
        }
        console.log('PASS: a team row marks Needs you only for a blocked agent that is unseen');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
