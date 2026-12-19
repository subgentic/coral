// Tests of individual rows must open the desktop Teams rosters explicitly (#27886).
// Phone Agents fixtures keep their own navigation and grouping behavior.
async function openDesktopTeams(ev) {
    return ev(`(async () => {
        if (innerWidth < 640 || document.body.classList.contains('popout-mode')) return;
        const st = window.__coralStatic || '/static/';
        const {importOnce} = await import(st + 'import_once.js');
        await importOnce('./desktop_teams.js'); await importOnce('./active_teams.js');
        localStorage.setItem('coral-teams-show-all', 'true');
        const {state} = await import(st + 'state.js');
        const render = await import(st + 'render.js');
        render.renderLiveSessions(state.liveSessions);
        for (let i = 0; i < 100; i++) { const b = document.querySelector('#live-sessions-list [data-on-click="desktop-team-fold"][aria-expanded="false"]'); if (!b) break; b.click(); }
        for (let i = 0; i < 100; i++) { const b = document.querySelector('#live-sessions-list [data-on-click="group-sleeping-expand"][aria-expanded="false"]'); if (!b) break; b.click(); }
    })()`);
}
module.exports = {openDesktopTeams};
