// Explicit setup for tests of individual phone cards in shared Teams rosters.
// Call after the fixture is rendered; folded-team tests do not use this helper.
async function openPhoneTeams(ev) {
    return ev(`(async () => {
        if (!matchMedia('(max-width: 767px), (pointer: coarse) and (max-height: 500px) and (max-width: 950px)').matches || document.body.classList.contains('popout-mode')) return;
        const base = window.__coralStatic || '/static/';
        const {importOnce} = await import(base + 'import_once.js');
        await importOnce('./desktop_teams.js');
        await importOnce('./active_teams.js');
        await importOnce('./status_groups.js');
        await importOnce('./phone_cards.js');
        localStorage.setItem('coral-teams-show-all', 'true');
        await (await import(base + 'mobile.js')).syncMobileAgentList();
        for (let i = 0; i < 100; i++) {
            const b = document.querySelector('#mobile-session-list [data-on-click="desktop-team-fold"][aria-expanded="false"]');
            if (!b) break;
            b.click();
        }
        for (let i = 0; i < 100; i++) {
            const b = document.querySelector('#mobile-session-list [data-on-click="group-sleeping-expand"][aria-expanded="false"]');
            if (!b) break;
            b.click();
        }
        // An expanded team can still summarize ready workers after a reload.
        // Individual-card fixtures open that real disclosure as well.
        for (let i = 0; i < 100; i++) {
            const b = document.querySelector('#mobile-session-list [data-on-click="status-fold"][aria-expanded="false"]');
            if (!b) break;
            b.click();
        }
        return true;
    })()`);
}
module.exports = {openPhoneTeams};
