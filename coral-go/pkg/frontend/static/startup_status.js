/* Polling the server's startup status (moved out of app.js, #5082; no behaviour change). */
import { markReady } from './ready.js';
import { isSignedOut } from './overload.js';
import { fetchSystemStatus } from './system_status.js';
import { showDatabaseWarning, showDataFolderWarning, showFirewallWarning, showSecurityWarning } from './update_check.js';
import { importOnce } from './import_once.js';
import { inboxPainted } from './inbox_tab.js';
import { dashboardSessionsLoaded, dashboardStartupComplete, dashboardFailed } from './dashboard_analytics.js';
import { loadLiveSessions } from './api.js';
import { isCloud } from './server_base.js';
import { startSigninLine } from './signin_line.js';

// window.__coralReady 'liveListLoaded': the page start loads the live list twice, once at
// once and once when the startup check finds the server ready (the two join when they
// overlap). The part is marked when both have settled, loaded or failed, so a test that
// injects state after it can't have a late list answer land on top. A startup check that
// fails, or a page without one, counts as settled for this, so the signal never hangs.
let _startListLoads = 2;

export const _startListLoadSettled = () => { if (--_startListLoads === 0) markReady('liveListLoaded'); };

let _pollListLoadSettled = false;

const _settlePollListLoad = () => { if (!_pollListLoadSettled) { _pollListLoadSettled = true; _startListLoadSettled(); } };

// The server checks its databases a minute after it starts (#4157); a page opened before
// then asks once more a little after, so a damaged database is not only in the log.
const DATABASE_RECHECK_MS = 90_000;

// Load the notice only after the browser has painted the dashboard. Its server-side
// launch gate is authoritative, so this read is informational rather than a startup prerequisite.
function afterFirstContentfulPaint(callback) {
    const hasPainted = () => performance.getEntriesByType('paint').some(entry => entry.name === 'first-contentful-paint');
    if (hasPainted()) { callback(); return; }
    if (typeof PerformanceObserver === 'function') {
        const observer = new PerformanceObserver(list => {
            if (list.getEntries().some(entry => entry.name === 'first-contentful-paint')) {
                observer.disconnect();
                callback();
            }
        });
        observer.observe({ type: 'paint', buffered: true });
        return;
    }
    requestAnimationFrame(() => requestAnimationFrame(callback));
}

async function recheckDatabases() {
    if (isSignedOut()) return; /* a signed-out page makes no /api request (#12444) */
    try {
        const resp = await fetchSystemStatus({ fresh: true });
        if (!resp.ok) return;
        const data = await resp.json();
        if (data && data.database_warning) showDatabaseWarning(data.database_warning);
    } catch { /* not shown; the next page load asks again */ }
}

export function pollStartupStatus() {
    afterFirstContentfulPaint(inboxPainted); // the Inbox badge's unread rule, after the dashboard is painted, local or on the hub (task #24151)
    const el = document.getElementById('startup-loading');
    if (!el) { _settlePollListLoad(); return; }
    let firstCheck = true;   // the first answer may be the one the page's other startup callers share; a retry must be fresh
    const check = async () => {
        if (isSignedOut()) return; /* a signed-out page makes no /api request (#12444) */
        // The hub has no local startup phase: each machine is its own server, and the merged list
        // fills in as the feed reports them, so there is nothing to wait for here.
        if (isCloud()) {
            el.classList.add('hidden');
            dashboardStartupComplete();
            loadLiveSessions(dashboardFailed).then(dashboardSessionsLoaded).finally(_settlePollListLoad);
            return;
        }
        try {
            const resp = await fetchSystemStatus({ fresh: !firstCheck });
            firstCheck = false;
            if (!resp.ok) { dashboardFailed('status_fetch_http'); _settlePollListLoad(); setTimeout(check, 2000); return; }
            const data = await resp.json();
            if (!data || typeof data.startup_complete !== 'boolean') throw new SyntaxError('Invalid startup status');
            if (data.startup_complete) {
                // The local sign-in banner's strip is settled before the page shows, so the terminal is sized once with it (or without it). Only the
                // startup overlay waits for it (a check that is slow or fails does not hold the page past 1.5 s): the rest of startup, the list load
                // included, keeps the timing it had, so nothing else moves when the check is slow (#4291).
                Promise.race([importOnce('./local_auth_banner.js').then(m => m.startLocalAuthBanner()), new Promise(r => setTimeout(r, 1500))])
                    .catch(() => {}).then(() => el.classList.add('hidden'));
                if (data.security_warning) showSecurityWarning(data.security_warning); // #3637
                if (data.data_folder_warning) showDataFolderWarning(data.data_folder_warning, adoptDataFolder); // #12591: Coral runs as usual; this only offers to adopt the folder
                if (data.firewall_warning) showFirewallWarning(data.firewall_warning); // #97: a broad Windows Firewall rule for Coral's programs
                startSigninLine(data); // #5478: the one calm line while Claude is not signed in
                // The server checks its databases a minute after it starts (#4157): look again then.
                if (data.database_warning) showDatabaseWarning(data.database_warning);
                else setTimeout(recheckDatabases, DATABASE_RECHECK_MS);
                dashboardStartupComplete();
                afterFirstContentfulPaint(() => {
                    importOnce('./launch_disclosure.js').then(m => m.refreshLaunchDisclosure()).catch(() => {});
                });
                // One question at a time: set a password (#3948, once, while none is set), then Coral Hub sign-in (#3966, once, for a
                // computer already linked to Coral Hub). The second waits if the first is still open.
                // On a fresh install the first-launch Connect screen is asked first (#11464): the password waits for its answer, for at most 15 s.
                importOnce('./editions.js').then(m => Promise.race([m.firstOfferDone, new Promise(r => setTimeout(r, 15000))])).catch(() => {})
                    .then(() => importOnce('./password_ui.js')).then(m => m.maybePromptSetPassword({ reuse: true })).catch(() => {})
                    .then(() => importOnce('./hub_notice.js')).then(m => m.maybeOfferHubSignin({ reuse: true })).catch(() => {});
                loadLiveSessions(dashboardFailed).then(dashboardSessionsLoaded).finally(_settlePollListLoad);
                return;
            }
        } catch (error) { dashboardFailed(error instanceof SyntaxError ? 'status_fetch_invalid' : 'status_fetch_network'); _settlePollListLoad(); }
        setTimeout(check, 2000);
    };
    check();
}

/** "This is my data folder" (#12591): adopt the folder in place. The server answers only the person at the dashboard. */
async function adoptDataFolder() {
    const resp = await fetch('/api/system/data-folder/adopt', { method: 'POST' });
    if (!resp.ok) throw new Error('adopt_failed');
}
