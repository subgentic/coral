/* Pinned folders (#3630): a folder the Operator pins stays in the Agents list as an ordinary
 * folder entry, with no agents in it if none run there, ready to launch into from its menu,
 * until it is unpinned. Pins live on the computer the folder is on (GET/POST/DELETE /api/pinned-folders there: this Coral's own, or a registered computer's through
 * /api/remote/<id>, #12653); adding and removing them is the Operator's. Open folder (the home page and the +New chooser) pins a
 * folder; any folder's menu pins or unpins it. */

import { reasonOf } from './request_json.js';
import { showToast } from './utils.js';
import { unpinWords } from './agent_words.js';
import { identityKey, LOCAL_SERVER, serverFetch, normServer, isLocalServer, splitKey, isCloud } from './server_base.js';
import { inboxSources } from './inbox_servers.js';
import { importOnce } from './import_once.js';

let _pins = []; // [{ path, name, exists, server }]: server is the computer the folder is on ('local' for this one)

const norm = p => String(p || '').replace(/[\\/]+$/, '');

/** The pinned folders, oldest pin first. */
export function pinnedFolders() { return _pins; }

/** Whether the folder at dir is pinned. */
export function isPinnedDir(dir, server) {
    const d = norm(dir), s = normServer(server);
    return !!d && _pins.some(p => norm(p.path) === d && normServer(p.server) === s);
}

/** The pins with no agent among sessions (by folder path), each with the list key its entry
 *  uses: the folder's name, or "name · parent" when another folder of that name is listed. */
export function emptyPins(sessions, takenKeys) {
    const dirs = new Set((sessions || []).filter(s => s.working_directory).map(s => `${normServer(s.server)}|${norm(s.working_directory)}`));
    const out = [];
    for (const p of _pins) {
        const at = normServer(p.server);
        if (dirs.has(`${at}|${norm(p.path)}`)) continue;
        let key = identityKey(at, p.name);
        if (takenKeys && takenKeys.has(key)) {
            const parts = norm(p.path).split(/[\\/]/);
            key = identityKey(at, `${p.name} · ${parts[parts.length - 2] || ''}`);
        }
        out.push({ ...p, key });
    }
    return out;
}

/** The pinned folder's path for an empty pin's list key ('' when it isn't one). */
let _keyToPath = new Map();
export function notePinKeys(pins) { for (const p of pins) _keyToPath.set(p.key, p.path); }
export function pinPathForKey(key) { return _keyToPath.get(key) || ''; }
/** The list key of the empty pin for a folder path ('' when it is not one). */
export function pinKeyForPath(path, server) { for (const [k, p] of _keyToPath) if (norm(p) === norm(path) && (server === undefined || splitKey(k).server === normServer(server))) return k; return ''; }

// render.js imports this module, so the list is re-rendered through a late import.
function rerender() {
    importOnce('./render.js').then(m => m.scheduleLiveSessionsRender()).catch(() => {});
}

/** Load the pins (once at start, and after each change). */
export async function loadPinnedFolders({ render = true } = {}) {
    // Every computer the page reads (this one, and each registered one that is online; through the Hub only those): a bare /api path through the Hub is the Hub's own, which pins nothing (coral-hub #156820).
    // A computer that cannot be read keeps the pins it had.
    const sources = inboxSources();
    if (isCloud() && !sources.length) return _pins; // Hub origin owns no computer pins; wait for inventory.
    const asked = sources.length ? sources : [LOCAL_SERVER];
    const lists = await Promise.all(asked.map(async server => {
        try {
            const resp = await serverFetch(isLocalServer(server) ? undefined : server, '/api/pinned-folders');
            if (!resp.ok) return null;
            const data = await resp.json();
            return Array.isArray(data.folders) ? data.folders.map(p => ({ ...p, server: normServer(server) })) : [];
        } catch { return null; }
    }));
    const next = [];
    lists.forEach((rows, k) => { if (rows === null) next.push(..._pins.filter(p => normServer(p.server) === normServer(asked[k]))); else next.push(...rows); });
    _pins = next;
    _keyToPath = new Map();
    if (render) rerender();
    return _pins;
}

export async function send(method, path, server, extra = {}) { // extra: { create: true } makes a folder that is not there first (task #28182)
    const resp = await serverFetch(isLocalServer(server) ? undefined : server, '/api/pinned-folders', {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, ...extra }),
    });
    let body = {};
    try { body = await resp.json(); } catch { /* not JSON */ }
    return { ok: resp.ok, body };
}

/** Pin the folder at path; resolves to the pinned folder, or null (the reason is shown). */
export async function pinFolder(path, server) {
    try {
        const { ok, body } = await send('POST', path, server);
        if (!ok) {
            showToast(body.error ? `Not pinned: ${await reasonOf(body, 'it was refused')}` : 'Could not pin the folder', true);
            return null;
        }
        await loadPinnedFolders();
        showToast(`Pinned ${body.name || 'the folder'}`);
        return body;
    } catch {
        showToast('Could not pin the folder', true);
        return null;
    }
}

/** Unpin the folder at path. */
export async function unpinFolder(path, server) {
    try {
        const { ok, body } = await send('DELETE', path, server);
        if (!ok) {
            showToast(body.error ? `Not unpinned: ${await reasonOf(body, 'it was refused')}` : 'Could not unpin the folder', true);
            return false;
        }
        await loadPinnedFolders();
        showToast(unpinWords(path), false, undefined, { action: { label: 'Undo', onClick: () => { pinFolder(path, server); } } }); // what it did and did not do, and the way back (#10139)
        return true;
    } catch {
        showToast('Could not unpin the folder', true);
        return false;
    }
}

// ── Open folder (the home page and the +New chooser): the dialog is loaded when it is first opened ─────────
const dialog = () => importOnce('./open_folder_dialog.js');
export const showOpenFolderModal = server => dialog().then(m => m.show(server));
export const openFolderServerChanged = value => dialog().then(m => m.serverChanged(value));
export const submitOpenFolder = () => dialog().then(m => m.submit());
export function hideOpenFolderModal() {
    const modal = document.getElementById('open-folder-modal');
    if (modal) modal.style.display = 'none';
}
