// Fixtures that inspect individual desktop agents must open the Teams rosters first.
// Uses the real fold controls; it does not change the desktop view or replace product markup.
module.exports = async function expandDesktopTeams(ev, { sleeping = false } = {}) {
    await ev(`(async () => {
        const st = window.__coralStatic || '/static/';
        const { importOnce } = await import(st + 'import_once.js');
        await Promise.all(['./desktop_teams.js', './status_groups.js', './active_teams.js', './team_activity.js', './computer_order.js'].map(p => importOnce(p)));
        const { state } = await import(st + 'state.js');
        const render = await import(st + 'render.js');
        localStorage.setItem('coral-teams-show-all', 'true');
        render.renderLiveSessions(state.liveSessions);
        for (const b of [...document.querySelectorAll('#live-sessions-list [data-on-click="desktop-team-fold"][aria-expanded="false"]')]) {
            document.querySelector('#live-sessions-list [data-on-click="desktop-team-fold"][data-team="' + CSS.escape(b.dataset.team) + '"]')?.click();
        }
        return true;
    })()`);
    if (sleeping) await ev(`(() => {
        for (const b of [...document.querySelectorAll('#live-sessions-list [data-on-click="group-sleeping-expand"][aria-expanded="false"]')]) {
            document.querySelector('#live-sessions-list [data-on-click="group-sleeping-expand"][data-group="' + CSS.escape(b.dataset.group) + '"]')?.click();
        }
        return true;
    })()`);
};
