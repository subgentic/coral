// Task #28043 (Codex beta walk #28039, finding 2): the person approved the Orchestrator's plan from Needs you, and the bar over its chat still said "1 item waiting on you · Review ›"
// for up to a minute (the bar kept its own count 30 s, and the count it read kept the team's files 30 s). A question answered from Needs you, or a file approved anywhere, now leaves
// the bar at once. The questions and the team's files are stubbed in the page; the Orchestrator is a mock agent. 1280.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        // The page's reads of the questions and of the team's files answer from window.__asks and window.__files.
        await ev(`(() => { window.__asks = []; window.__files = 0; const original = window.fetch; window.fetch = (url, opts) => {
            const u = String(url), json = body => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            if (u.includes('/api/team-artifacts?')) return json({ total: window.__files, artifacts: window.__files ? [{ name: 'plan.md' }] : [] });
            if (/\\/api\\/operator-asks(\\?|$)/.test(u) && !u.includes('state=answered')) return json(window.__asks);
            return original(url, opts); }; return true; })()`);
        await ev(`(()=>{localStorage.removeItem('coral-desktop-agent-view');window.__m.agents={};for(const [i,name] of ['Orchestrator','Lead'].entries())window.__m.add(name,name[0],3,{board_project:'desktop-team',display_name:name,board_is_orchestrator:i===0,sleeping:false});T.state.liveSessions=Object.values(window.__m.agents).map(a=>({...window.__m.entry(a),summary:'Plan',working:false}));T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
        await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item').length>=2`, 'the agents are listed');
        await ev(`document.querySelector('.sidebar-header [data-display-button]').click();true`);
        await waitFor(`!!document.querySelector('#display-panel [data-desktop-view="teams"]')?.getClientRects().length`, 'the Teams view choice', 4000);
        await ev(`document.querySelector('#display-panel [data-desktop-view="teams"]').click();true`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length===1`, 'one team row');
        await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-open"]').click();true`);
        await waitFor(`!!document.querySelector('.desktop-team-agents .session-group-item')`, 'the team is open');
        await ev(`[...document.querySelectorAll('.desktop-team-agents .session-group-item')].find(li=>/Orchestrator/.test(li.textContent)).click();true`);
        await waitFor(`!!document.querySelector('#live-session-view')?.getClientRects().length && document.querySelector('#terminal-header-identity')?.textContent.includes('Orchestrator')`, "the Orchestrator's chat is open");
        const bar = `(document.querySelector('#desktop-team-needs')?.textContent || '')`;
        const count = `(async () => { const ask = await import(${S} + 'operator_asks.js'), ib = await import(${S} + 'inbox_sidebar.js'); await ask.refreshOperatorAsks(true); await ib.refreshTeamNeedsCount('desktop-team', true); await ib.refreshTeamNeedsCount('desktop-team', true); return true; })()`;

        // 1. A plan to approve: one Yes / No question from the Orchestrator. The bar says so; Approve from Needs you takes the question out (as leave_at_once does) and the bar goes at once.
        await ev(`window.__asks = [{ id: 41, kind: 'ask', board: 'desktop-team', asker: 'Orchestrator', text: '@Operator Proposed breakdown for approval.', buttons: [{ label: 'Approve', action: 'yes', state: 'pending' }, { label: 'Deny', action: 'no', state: 'pending' }], created_at: new Date().toISOString() }]; true`);
        await ev(count);
        await waitFor(`${bar}.includes('1 item waiting on you')`, 'the plan question is on the bar', 8000, bar);
        await shot('desktop-team-needs-before-approve');
        await ev(`(async () => { const ask = await import(${S} + 'operator_asks.js'); window.__asks = []; ask.hideAsk(ask.operatorAsks().find(a => a.id === 41)); return true; })()`);
        await waitFor(`!document.querySelector('#desktop-team-needs')`, 'approved from Needs you: the bar goes at once', 1500, bar);
        await shot('desktop-team-needs-after-approve');

        // 2. A file in review, approved somewhere: the files feed moves, and the bar reads the team's files again at once.
        await ev(`window.__files = 1; true`);
        await ev(count);
        await waitFor(`${bar}.includes('1 item waiting on you')`, 'the file is on the bar', 8000, bar);
        await ev(`(async () => { const f = await import(${S} + 'artifacts_feed.js'); f.publishArtifactsRev({ 'desktop-team': 7 }); window.__files = 0; f.publishArtifactsRev({ 'desktop-team': 8 }); return true; })()`);
        await waitFor(`!document.querySelector('#desktop-team-needs')`, 'a file approved: the bar goes at once', 3000, bar);
        console.log('PASS desktop_team_needs_answered: a question answered from Needs you, or a file approved, leaves the bar over the Orchestrator\'s chat at once');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
