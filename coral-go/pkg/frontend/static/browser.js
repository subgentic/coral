/* Directory browser for session launch modal */

import { escapeHtml, escapeAttr } from './utils.js';
import { registerActions, textOf } from './actions.js';
import { serverFetch, LOCAL_SERVER, normServer, isCloud } from './server_base.js';
import { recentDirsKey, machineBlock } from './launch_server.js';
import { browserLocal } from './safe_storage.js';
import { importOnce } from './import_once.js';

/* Multi-server hub: a directory input may belong to a remote server. The
 * launch modals register a resolver (input id -> server id) so listing,
 * git checks and the "recent" list all go to / come from that server. With no
 * resolver (hub off) everything is local, exactly as before. */
let _dirServerResolver = null;
export function setDirServerResolver(fn) { _dirServerResolver = typeof fn === 'function' ? fn : null; }
function activeServer() {
    if (_activeDirInputId === 'open-folder-dir') return normServer(document.getElementById('open-folder-modal')?.dataset.server); // Open folder's own computer (#27150): the folder is browsed where it will be pinned
    return normServer(_dirServerResolver ? _dirServerResolver(_activeDirInputId) : LOCAL_SERVER);
}

/** The computer the open list browses (another computer's folders are listed by that computer). */
export const folderServer = () => activeServer();

let browserCurrentPath = "~";
// Track which dir-input + browser pair is active
let _activeDirInputId = "launch-dir";
let _activeBrowserId = "dir-browser";
let _activeListId = "browser-list";
let _activePathId = "browser-current-path";

const MAX_RECENT_DIRS = 6;

export function getRecentDirs(server = LOCAL_SERVER) {
    try {
        const dirs = JSON.parse(browserLocal.get(recentDirsKey(server)) || "[]");
        return Array.isArray(dirs) ? dirs.filter(d => typeof d === "string") : [];
    } catch (_) {
        return [];
    }
}

/* Remember a working directory an agent was launched into (most recent first) */
export function recordRecentDir(path, server = LOCAL_SERVER) {
    path = (path || "").trim();
    if (path.length > 1) path = path.replace(/\/+$/, "");
    if (!path) return;
    const dirs = [path, ...getRecentDirs(server).filter(d => d !== path)].slice(0, MAX_RECENT_DIRS);
    try {
        browserLocal.set(recentDirsKey(server), JSON.stringify(dirs));
    } catch (_) {}
}

/** Drop the recent folders that are gone from this computer (#11336 item 9: the browser keeps them when the data folder is wiped, so a person was offered buttons to folders that do not exist).
 *  Only for this computer's own dashboard: there the folder list answers 403 for a folder that does not exist, is not a folder or is a network path, and for nothing else; a server that is
 *  another computer, or Coral Hub, is not asked. A network error or any other answer keeps the folder. Resolves true when the list changed. */
export async function pruneMissingRecents(server = LOCAL_SERVER) {
    if (normServer(server) !== LOCAL_SERVER || isCloud()) return false;
    const dirs = getRecentDirs(server);
    if (!dirs.length) return false;
    const gone = new Set();
    await Promise.all(dirs.map(async d => {
        try {
            const r = await serverFetch(server, `/api/filesystem/list?path=${encodeURIComponent(d)}`, { cache: 'no-store' });
            if (r.status === 403) gone.add(d);
        } catch { /* cannot ask: keep it */ }
    }));
    if (!gone.size) return false;
    const now = getRecentDirs(server).filter(d => !gone.has(d)); // read again: a launch while we asked may have added one
    try { browserLocal.set(recentDirsKey(server), JSON.stringify(now)); } catch (_) { return false; }
    return true;
}

function renderRecentDirs() {
    const browser = document.getElementById(_activeBrowserId);
    if (!browser) return;
    let section = browser.querySelector(".dir-browser-recents");
    const dirs = getRecentDirs(activeServer());
    if (!dirs.length) {
        if (section) section.remove();
        return;
    }
    if (!section) {
        section = document.createElement("div");
        section.className = "dir-browser-recents";
        browser.querySelector(".dir-browser-header").after(section);
    }
    section.innerHTML = `<div class="dir-browser-recents-label">Recent</div>` +
        dirs.map(dir => `<div class="dir-browser-recent" data-on-click="browser-recent" role="button" tabindex="0" data-key-click data-dir="${escapeAttr(dir)}" title="${escapeAttr(dir)}">
                <span class="dir-icon material-icons" aria-hidden="true">history</span>
                <span class="dir-name">${escapeHtml(dir.replace(/.*[\\/](?=.)/, ""))}</span>
                <span class="dir-browser-recent-path">&lrm;${escapeHtml(dir)}</span>
            </div>`).join("");
}

function getCoralRoot() {
    // The hub's coral root is a hub-local path; a remote starts at its own home,
    // asked for as an empty path: the machine lists its home for that. It answers
    // "~" (never its absolute home, which names the account), and "~/folder" is
    // what a click asks for next: the hub tunnel takes that form on this route
    // (pkg/tunnel homeRef, #4527); any other "~" path is refused (safeRef).
    if (activeServer() !== LOCAL_SERVER) return "";
    const input = document.getElementById(_activeDirInputId);
    return (input && input.dataset.coralRoot) || "~";
}

/** Where Browse starts: the folder typed in the input, else the coral root. On a
 *  remote "~" and "~/folder" (what an earlier Browse put in the input) cross the hub
 *  tunnel (#4527); any other "~..." (a "~user") doesn't, so it starts at the remote's
 *  home instead (#3491). */
export function browseStartPath(inputPath, remote, coralRoot) {
    const typed = (inputPath || '').trim();
    if (remote) return typed.startsWith('~') && typed !== '~' && !typed.startsWith('~/') ? '' : typed;
    return typed || coralRoot;
}

export function toggleBrowser(dirInputId, browserId, listId, pathId) {
    // Open folder is lazy. Its show callback initializes the chosen computer and
    // closes the old browser; finish that before a Browse requested in the same
    // turn, or show() would hide the newly populated list (#27504).
    if (dirInputId === 'open-folder-dir') return importOnce('./open_folder_dialog.js').then(() => toggleReadyBrowser(dirInputId, browserId, listId, pathId));
    return toggleReadyBrowser(dirInputId, browserId, listId, pathId);
}

async function toggleReadyBrowser(dirInputId, browserId, listId, pathId) {
    // If called with arguments, use those; otherwise default to agent form
    if (dirInputId) {
        _activeDirInputId = dirInputId;
        _activeBrowserId = browserId;
        _activeListId = listId;
        _activePathId = pathId;
    } else {
        _activeDirInputId = "launch-dir";
        _activeBrowserId = "dir-browser";
        _activeListId = "browser-list";
        _activePathId = "browser-current-path";
    }

    const browser = document.getElementById(_activeBrowserId);
    const isVisible = browser.style.display !== "none";
    if (!isVisible) { // every Browse opens the one Choose a folder window (task #28190): New team's, for every dialog that picks a folder
        const input = document.getElementById(_activeDirInputId);
        browser._openedWith = input ? input.value : undefined; // what Cancel puts back: the list writes the field at every step
        try { (await importOnce('./folder_window.js')).folderWindow(browser, input); } catch (e) { console.error(e); } // the list still opens if the window could not be made
    }
    browser.style.display = isVisible ? "none" : "";
    if (!isVisible) {
        importOnce('./browser_filter.js').then(m => m.mount(browser)).catch(() => {});
        const inputPath = document.getElementById(_activeDirInputId).value;
        browserCurrentPath = browseStartPath(inputPath, activeServer() !== LOCAL_SERVER, getCoralRoot());
        renderRecentDirs();
        loadBrowserEntries(browserCurrentPath);
    }
}

export async function loadBrowserEntries(path) {
    const list = document.getElementById(_activeListId);
    const pathDisplay = document.getElementById(_activePathId);
    list.innerHTML = '<li class="empty-state">Loading...</li>';

    const server = activeServer(), panel = document.getElementById(_activeBrowserId);
    // Coral Hub with no machine connected has no folders to browse: say what to do, not "Failed to load".
    if (machineBlock()) { list.innerHTML = `<li class="empty-state">${machineBlock()}</li>`; return; }
    try {
        const resp = await serverFetch(server, `/api/filesystem/list?path=${encodeURIComponent(path)}`);
        const data = await resp.json();
        // The input may have been re-pointed at another server while we waited;
        // never write a path from one server into a field now owned by another.
        if (server !== activeServer()) return;
        // Cancel or Escape closed the window while the list was loading: the field already holds what it had when Browse opened, so a late answer does not write it again (task #28190).
        if (panel && panel.style.display === 'none') return;

        if (data.error) {
            list.innerHTML = `<li class="empty-state">${escapeHtml(data.error)}</li>`;
            return;
        }

        browserCurrentPath = data.path;
        pathDisplay.textContent = data.path;
        const dirInput = document.getElementById(_activeDirInputId);
        dirInput.value = data.path;
        if (_activeDirInputId === 'launch-team-dir') dirInput.dataset.trustChosen = data.path;
        dirInput.dispatchEvent(new Event('change', { bubbles: true })); // bubbling: the Open folder box's error line is taken away by a delegated listener (#10572)

        (await importOnce('./browser_filter.js')).renderEntries(list, data.entries);
    } catch (e) {
        list.innerHTML = '<li class="empty-state">Failed to load</li>';
        console.error(e);
    }
}

export function browserNavigateTo(name) {
    const newPath = browserCurrentPath + "/" + name;
    loadBrowserEntries(newPath);
}

export function browserSelectRecent(path) {
    // A recent folder is a choice, not a step on the way: the list closes once it is in the field.
    loadBrowserEntries(path).then(browserUse);
}

/** "Use this folder": the field already holds the folder the list is showing; close the list so what is under it (More options) has the room (#6199). */
export function browserUse() {
    const browser = document.getElementById(_activeBrowserId);
    if (browser) browser.style.display = "none"; // display-ok: the closed state toggleBrowser sets, the list is shown and hidden by its inline display
    document.getElementById(_activeDirInputId)?.focus();
}

export function browserNavigateUp() {
    const parts = browserCurrentPath.split("/");
    if (parts.length > 1) {
        parts.pop();
        const parent = parts.join("/") || "/";
        loadBrowserEntries(parent);
    }
}

// The folder browser's recent folders and its entries (#3645).
registerActions({
    'launch-dir-recent': el => { const d = textOf(el.dataset.dir, 4096), team = el.dataset.team === '1', i = document.getElementById(team ? 'launch-team-dir' : 'launch-dir'); if (d && i) { i.value = d; if (team) i.dataset.trustChosen = d; i.dispatchEvent(new Event('input', { bubbles: true })); if (team) i.dispatchEvent(new Event('change', { bubbles: true })); /* the choice is the trust (task #24302) */ document.getElementById(team ? 'launch-team-next' : 'launch-agent-next')?.focus(); } }, // (a team's folder, #7407)
    'browser-recent': el => { const d = textOf(el.dataset.dir, 4096); if (d) window.browserSelectRecent(d); },
    'browser-nav': el => { const n = textOf(el.dataset.name, 1024); if (n) window.browserNavigateTo(n); },
});
