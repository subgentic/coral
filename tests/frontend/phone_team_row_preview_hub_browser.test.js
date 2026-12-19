// Task #27173 (Beta Tester 2 #27144): the Hub home's row for a team on a computer reached through the Hub said "No messages yet" although the team had posts. The row's second line was the lead agent's
// goal only; a lead with no summary or first prompt (which is what a computer's live row carries when its agent has just started) left it empty. The line is now the team's newest message (the live rows'
// last_message, "You: ..." for the person's words), then the lead's goal, then "No messages yet". The page is the Hub's (cloud mode, fake computers); 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

const PATCH = `(() => {
    const at = m => new Date(Date.now() - m * 60000).toISOString();
    window.__hubSessionPatch = s => s.server !== 'm2' ? s : { ...s, board_project: 'remote-team', board_job_title: 'Orchestrator', board_is_orchestrator: true, summary: '', first_prompt: '',
        last_message: { role: 'assistant', text: 'Merged the checkout fix and queued the release', at: at(3) } };
})()`;

(async () => {
    for (const [label, w, h, mobile] of [['390', 390, 844, true]]) {
        const { client, Page, Emulation, ev, waitFor } = await connect();
        try {
            await setupHubWorld({ client, Page, Emulation, width: w, height: h, mobile, hubFeed: true });
            await Page.addScriptToEvaluateOnNewDocument({ source: PATCH });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
            await waitFor(`typeof window.switchNavTab === 'function' && !!window.__coralReady`, `${label}: the dashboard`);
            await coralReady(ev, 'startup', 'liveList', 'settings');
            // Task #27667: the team header is the name, the awake count, the icons and the signal line only; the newest message is not on it.
            await waitFor(`[...document.querySelectorAll('#mobile-session-list .desktop-team-row')].some(e => /remote-team/.test(e.textContent))`, `${label}: the remote team's row`, 10000)
                .catch(async e => { throw new Error(e.message + ' | rows: ' + await ev(`JSON.stringify([...document.querySelectorAll('#mobile-session-list .desktop-team-row, .desktop-team-row')].map(r => r.textContent.trim().slice(0, 120)))`)); });
            const row = await ev(`(() => { const r = [...document.querySelectorAll('#mobile-session-list .desktop-team-row')].find(e => /remote-team/.test(e.textContent)); return { text: r.textContent.trim(), summary: !!r.querySelector('.phone-team-summary') }; })()`);
            assert.equal(row.summary, false, `${label}: the team header has no summary line ${JSON.stringify(row)}`);
            assert.ok(!/No messages yet|Merged the checkout fix/.test(row.text), `${label}: the team header does not carry the message preview ${JSON.stringify(row)}`);
        } finally { try { client.close(); } catch {} }
    }
    console.log('PASS phone_team_row_preview_hub: a remote team header carries no message preview (390)');
})().catch(e => { console.error(e); process.exit(1); });
