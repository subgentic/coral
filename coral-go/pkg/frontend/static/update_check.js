/* Update notification — checks for new Coral releases on GitHub */

import { escapeHtml, showToast, escapeAttr } from './utils.js';
import { registerActions, textOf } from './actions.js';
import { browserLocal } from './safe_storage.js';
import { reportUpdate } from './dashboard_analytics.js';
import { noticeColumn, announceNotice } from './notifications.js';
import { importOnce } from './import_once.js';

/**
 * Fetch update info from the backend and show a toast if a new version is available.
 * Pass force=true to bypass dismissal (e.g. manual "Check for updates" click).
 */
export async function checkForUpdates(force = false) {
    // Respect opt-out (only for automatic checks)
    if (!force && browserLocal.get("coral-update-check-enabled") === "false") return;

    try {
        // A manual check asks again (the server answers from a cache and refreshes at most once a minute, #4133).
        const resp = await fetch(force ? "/api/system/update-check?refresh=1" : "/api/system/update-check");
        const data = await resp.json();

        // A release that is not approved is news only on the Agentic channel: an older server or a stale answer must not show it on the Approved one (task #26901).
        if (!data.available || (data.approved === false && data.channel !== "agentic")) {
            if (force) showToast("You're on the latest version.");
            return;
        }

        // Skip if user already dismissed this version (automatic check only)
        if (!force && browserLocal.get("coral-update-dismissed") === data.latest) return;

        const inApp = await inAppPath();
        // Ready: update_ui.js's notice and the top bar are the way, no second, worse one (GitHub's download page). Not ready yet: nothing is said until it is (task #27131); a person who asked gets one line.
        if (inApp) document.getElementById("update-toast")?.remove();
        if (inApp === 'ready') { if (force) (await importOnce('./update_ui.js')).askAgain(); return; }
        if (inApp === 'coming') { if (force) showToast(`Coral v${data.latest} is out. It is not ready to install yet.`); return; }
        showUpdateToast(data);
    } catch {
        if (force) showToast("Could not check for updates.");
    }
}

/**
 * Dismiss the update toast and remember the dismissed version.
 */
export function dismissUpdateToast(version) {
    browserLocal.set("coral-update-dismissed", version);
    document.getElementById("update-toast")?.remove();
}

/** How this Coral will take the update: 'ready' (downloaded, checked, the top bar offers it), 'coming' (it updates itself; nothing is staged yet: downloading, not promoted, or a check to retry), or '' (it cannot, so GitHub's page is the way). */
async function inAppPath() {
    try {
        const { fetchUpdateStatus, canStart } = await importOnce('./update_api.js');
        const { relaunchOffered } = await importOnce('./update_ui.js');
        const s = await fetchUpdateStatus();
        if (!s || !s.enabled) return '';
        if (relaunchOffered(s) && canStart(s)) return 'ready';
        const why = s.relaunch.reason; // nothing is wrong with this install and the update just is not ready; any permanent reason keeps the Download link
        return s.installKind !== 'homebrew' && s.installKind !== 'unwritable' && (!why || why === 'nothing_staged') && ['not_promoted', 'backoff', 'rate_limited', 'check_failed', 'not_checked', 'applying'].includes(s.notReady) ? 'coming' : '';
    } catch { return ''; }
}

function showUpdateToast(data) {
    // Remove any existing toast
    document.getElementById("update-toast")?.remove();

    // Parse release notes into first 5 bullet points
    let notesHtml = "";
    if (data.release_notes) {
        const lines = data.release_notes
            .split("\n")
            .map(l => l.trim())
            .filter(l => /^[-*] /.test(l));
        const items = lines.slice(0, 5).map(l => {
            const text = l.replace(/^[-*]\s*/, "").replace(/`/g, "").replace(/\s*\(?#\d+(, #\d+)*\)?/g, "").trim(); // plain words: no task numbers, no markup marks
            return `<li>${escapeHtml(text)}</li>`;
        });
        if (items.length) {
            notesHtml = `<ul class="update-toast-notes">${items.join("")}</ul>`;
        }
    }

    const downloadBtn = data.release_url
        ? `<a href="${escapeAttr(data.release_url)}" target="_blank" rel="noopener" class="update-toast-download" data-on-click="update-download" data-version="${escapeAttr(data.latest)}" data-channel="${data.channel === "agentic" ? "agentic" : "approved"}">Download v${escapeHtml(data.latest)}</a>`
        : "";

    const toast = document.createElement("div");
    toast.id = "update-toast";
    toast.className = "notice notice-info notice-float notice-flush update-toast";
    toast.innerHTML = `
        <div class="update-toast-body">
            <div class="update-toast-header">
                <span class="update-toast-title">
                    Coral v${escapeHtml(data.latest)} available${data.channel === "agentic" ? " (Agentic channel)" : ""}
                    <span class="update-toast-current">(you have v${escapeHtml(data.current)})</span>
                    ${data.approved === false ? '<span class="update-toast-current update-toast-unapproved">Not yet approved.</span>' : ""}
                </span>
                <button type="button" class="update-toast-more" data-on-click="notice-more" aria-expanded="false" aria-label="Show details" title="Show details"><span class="material-icons" aria-hidden="true">expand_more</span></button>
                <button class="update-toast-close ic-close" data-on-click="update-dismiss" data-version="${escapeAttr(data.latest)}" title="Dismiss"></button>
            </div>
            ${notesHtml}
            ${downloadBtn}
        </div>`;

    warningStack().prepend(toast); // first in the column: on a desktop it is still drawn at the top right; on a phone it heads the column of notices at the top, above the warnings (#6162)
    announceNotice(`Coral v${data.latest} is available`); // said once by the notices' own region: the notice carries no live role of its own (#6213)
    reportUpdate('update_notice_shown', data.latest, data.channel); // the toast is on the page (#5952)
}

/**
 * Show the server's security warning (a data folder other people on this computer can read,
 * #3637) where the update notice appears. It stays until closed and comes back on the next load
 * while the folder is still open to others. Text only, never HTML.
 */
export function showSecurityWarning(message) {
    showWarningToast("security-warning-toast", "Security warning", message);
}

/** A Windows Firewall rule broader than Coral needs (#97). Dismissed, it stays away while the server says the same: it came back on every page (task #25803). */
export function showFirewallWarning(message) {
    if (browserLocal.get("coral-firewall-dismissed") !== message) showWarningToast("firewall-warning-toast", "Windows Firewall", message, null, () => browserLocal.set("coral-firewall-dismissed", message));
}

/** The ids showed this database may be a copy of another Coral's (#12591): Coral runs as usual, and this warning offers "This is my data folder", which adopts the folder in place. adopt() resolves when it did. */
export function showDataFolderWarning(message, adopt) {
    showWarningToast("data-folder-warning-toast", "This data folder", message, { label: "This is my data folder", run: adopt });
}

export function showDatabaseWarning(message) {
    showWarningToast("database-warning-toast", "Database damage", message);
}

function showWarningToast(id, heading, message, action, dismissed) {
    if (!message || document.getElementById(id)) return;
    const toast = document.createElement("div");
    toast.id = id;
    toast.className = "notice notice-warn notice-float notice-flush update-toast security-warning-toast";
    // The message is the server's: it goes in as text, below.
    toast.innerHTML = `<div class="update-toast-body"><div class="update-toast-header"><span class="update-toast-title">${escapeHtml(heading)}</span><button type="button" class="update-toast-more" aria-expanded="false" aria-label="Show details" title="Show details"><span class="material-icons" aria-hidden="true">expand_more</span></button><button type="button" class="update-toast-close" title="Dismiss" aria-label="Dismiss: ${escapeAttr(heading)}">\u00d7</button></div><p class="security-warning-text"></p></div>`; // the × alone is read as "times"
    const body = toast.firstChild;
    body.lastChild.textContent = message;
    const [more, close] = body.querySelectorAll("button");
    close.addEventListener("click", () => { toast.remove(); dismissed?.(); });
    more.addEventListener("click", () => toggleNotice(more));
    if (action) { // one button that answers the warning: it goes when the answer worked, and says so when it did not
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-small update-toast-action";
        btn.textContent = action.label;
        const fail = document.createElement("p");
        fail.className = "security-warning-text update-toast-action-error";
        fail.setAttribute("role", "alert");
        fail.hidden = true;
        btn.addEventListener("click", async () => {
            btn.disabled = true;
            fail.hidden = true;
            try { await action.run(); toast.remove(); } catch { btn.disabled = false; fail.textContent = "That did not work. Coral's log says why."; fail.hidden = false; }
        });
        body.append(btn, fail);
    }
    warningStack().appendChild(toast);
    announceNotice(`${heading}: ${message}`, true); // the warning and its details, once, assertively, from the notices' own region: the buttons inside it are not read with it (#6213)
}

// The warnings (security, firewall, database) and the update notice share the page's column of notices (notifications.js noticeColumn), so two at once are not drawn over each other.
function warningStack() {
    noticeColumn();
    return document.getElementById("warning-toasts");
}

// On a phone a notice is one line (its title and two buttons) until opened; this opens or folds it, and says so to a screen reader (css hides the details by clipping, so an announced alert still carries them).
function toggleNotice(btn) {
    const toast = btn.closest(".update-toast");
    if (!toast) return;
    const open = toast.classList.toggle("expanded");
    btn.setAttribute("aria-expanded", String(open));
    const label = open ? "Hide details" : "Show details";
    btn.setAttribute("aria-label", label);
    btn.title = label;
}

// The update toast's close button (#3645).
registerActions({
    'notice-more': el => toggleNotice(el),
    'update-dismiss': el => { const v = textOf(el.dataset.version, 100); if (v) window.dismissUpdateToast(v); },
    // The Download link opens the release page by its own href; this only reports that it was opened (#5952).
    'update-download': el => { const v = textOf(el.dataset.version, 100); if (v) reportUpdate('update_offer_opened', v, el.dataset.channel); },
});
