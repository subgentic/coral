// Exercise the real Teams > Agents tab and its detail screen with each suite's board fixture.
const { waitFor, coralReady } = require('./wait');
async function openAgents(ev, team) {
    await coralReady(ev);
    // The team page also checks whether the board exists. A status-only fixture would
    // otherwise draw rows behind the missing-board screen when that request returns 404.
    await ev(`(async () => {
        const fetchBefore = window.fetch, team = ${JSON.stringify(team)};
        const probe = '/api/board/' + encodeURIComponent(team) + '/artifacts?limit=1';
        window.fetch = (u, o) => {
            const url = new URL(String(u), location.origin);
            return url.pathname + url.search === probe ? Promise.resolve(Response.json({ artifacts: [] })) : fetchBefore(u, o);
        };
        try { await window.showTeamAvailabilityWorkspace(team); }
        finally { window.fetch = fetchBefore; }
        return true;
    })()`);
    await waitFor(ev, `!!document.querySelector('.team-agents-body .agents-row, .team-agents-body .goals-failed, .team-agents-body .empty-state')?.getClientRects().length`, 'visible Agents tab');
}
async function openAgent(ev, name) {
    const row = `[...document.querySelectorAll('.team-agents-body .agents-row')].find(r => r.textContent.includes(${JSON.stringify(name)}))`;
    await waitFor(ev, `!!${row}`, name + ' row');
    await ev(`${row}.click(); true`);
    await waitFor(ev, `document.querySelector('.team-agent-page')?.textContent.includes(${JSON.stringify(name)})`, name + ' details');
}
module.exports = { openAgents, openAgent };
