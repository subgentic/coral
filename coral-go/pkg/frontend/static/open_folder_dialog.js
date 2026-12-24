/* The Open folder dialog (#3630): pins a folder to the Agents list, on this computer or, through a Hub, on a connected one (#27150). Loaded on first use (pinned_folders.js). */

import { reasonOf } from './request_json.js';
import { showToast, escapeHtml } from './utils.js';
import { normServer, isHub } from './server_base.js';
import { state } from './state.js';
import { pickerVisible, pickerOptions, coerceSelection, serverLabel, launchBlockReason } from './launch_server.js';
import { blockedReason } from './hub_access.js';
import { attachDialogFocus } from './dialog_focus.js';
import { importOnce } from './import_once.js';
import { send, loadPinnedFolders, pinKeyForPath, hideOpenFolderModal } from './pinned_folders.js';

/** The computer Open folder is for: the one the menu named, else (through a Hub) the first one that can be used; this one on its own. */
function openFolderTarget(server) {
    const want = typeof server === 'string' ? server : '';
    return normServer(coerceSelection(want, isHub(), state.servers));
}

/** The dialog's computer: a drop-down where a Hub has computers to choose (the Hub itself holds no folders, #27150), and what the person may do there said once above the folder. */
function syncOpenFolderServer() {
    const modal = document.getElementById('open-folder-modal'), row = document.getElementById('open-folder-server-row'), sel = document.getElementById('open-folder-server');
    if (!modal || !row || !sel) return;
    const at = normServer(modal.dataset.server);
    const show = isHub() && pickerVisible(true, state.servers);
    row.style.display = show ? 'flex' : 'none'; // display-ok: the row is a flex layout, hidden in its markup
    if (show) {
        let opts = pickerOptions(state.servers);
        if (!opts.some(o => o.id === at)) opts = [...opts, { id: at, label: serverLabel(at, state.servers), disabled: false }];
        sel.innerHTML = opts.map(o => `<option value="${escapeHtml(o.id)}"${o.disabled ? ' disabled' : ''}>${escapeHtml(o.label)}</option>`).join('');
        sel.value = at;
    }
    const why = isHub() ? (launchBlockReason(at, true, state.servers) || blockedReason(at, 'launch')) : ''; // offline, or this account may not launch there
    const note = document.getElementById('open-folder-access');
    if (note) note.textContent = why; // always in the page, only its words change, so a screen reader says them
    const btn = document.getElementById('open-folder-submit');
    if (btn) { btn.disabled = !!why; if (why) btn.title = why; else btn.removeAttribute('title'); }
}

/** Another computer was chosen: the folder, its list and any error are the last one's, so they go. */
export function serverChanged(value) {
    const modal = document.getElementById('open-folder-modal');
    if (!modal) return;
    modal.dataset.server = normServer(value);
    const input = document.getElementById('open-folder-dir'), err = document.getElementById('open-folder-error'), browser = document.getElementById('open-folder-browser');
    if (input) input.value = '';
    if (err) { err.textContent = ''; err.hidden = true; }
    if (browser) browser.style.display = 'none'; // display-ok: the closed state toggleBrowser sets
    syncOpenFolderServer();
}

export function show(server) { // server: the computer whose server menu offered it (empty: the first one that can be used; this one off a Hub); the folder is pinned there
    const modal = document.getElementById('open-folder-modal');
    if (!modal) return;
    modal.dataset.server = openFolderTarget(server);
    window.hideLaunchModal?.();
    const hiding = document.getElementById('launch-modal'); if (hiding && hiding.contains(document.activeElement)) document.activeElement.blur(); // Open folder is in the +New chooser now (#13012): the chooser's card is hidden, so the dialog's opener is the control the keyboard was on before it, as for any dialog opened from a menu
    const input = document.getElementById('open-folder-dir');
    const err = document.getElementById('open-folder-error');
    if (err) { err.textContent = ''; err.hidden = true; }
    const browser = document.getElementById('open-folder-browser');
    if (browser) browser.style.display = 'none'; // display-ok: the closed state toggleBrowser sets
    if (browser) browser._createFolder = path => { // the Choose a folder window's "Create this folder": the folder goes in the box and is made and added as Open folder does (task #28182)
        if (input) input.value = path;
        browser.style.display = 'none'; // display-ok: the window closes, the dialog says how it went
        return submit({ create: true });
    };
    syncOpenFolderServer();
    attachDialogFocus(modal);
    modal.style.display = 'flex'; // display-ok: a modal is shown by its inline display
    if (input) requestAnimationFrame(() => { if (browser && browser.style.display !== 'none') return; input.focus(); input.select(); }); // Browse pressed first: focus stays in the Choose a folder window (task #28190)
}

/** The folder just added is open in the list with its menu showing, so the next click is Add Agent or Add Terminal (#10077: the row used to appear closed, with its actions behind a hover). */
async function showFolderActions(path, server) {
    try {
        const { expandGroup } = await importOnce('./group_collapse.js');
        let opened = false;
        for (let i = 0; i < 30; i++) { // the list is drawn, and its keys are known, on a later frame
            await new Promise(r => setTimeout(r, 100));
            const key = pinKeyForPath(path, server);
            if (!key) continue;
            if (!opened) { expandGroup(key); opened = true; continue; } // the redraw after this is the one with the folder open
            const list = document.getElementById('live-sessions-list') || document.getElementById('mobile-session-list');
            const header = list && [...list.querySelectorAll('.session-group-header[data-group-name]')].find(h => h.dataset.groupName === key);
            const btn = header && header.querySelector('.group-kebab-btn');
            if (btn) { header.scrollIntoView?.({ block: 'nearest' }); btn.click(); return; }
        }
    } catch { /* the toast and the row are there */ }
}

/** The folder is not there: say so, with a button that makes it and adds it (task #28182; the server says which missing folders it can make). */
function offerCreate(err, full) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-small open-folder-create'; b.id = 'open-folder-create'; b.textContent = 'Create this folder';
    b.setAttribute('aria-label', `Create the folder ${full}`);
    b.addEventListener('click', () => submit({ create: true }));
    err.append(b);
}

export async function submit(opts = {}) {
    // The button is off while this computer cannot take a folder (offline, no launch permission) or while one is being sent: Enter in the box is the same press and does nothing then (task #27190).
    if (document.getElementById('open-folder-submit')?.disabled) return;
    const input = document.getElementById('open-folder-dir');
    const err = document.getElementById('open-folder-error');
    const path = (input?.value || '').trim();
    if (!path) {
        if (err) { err.textContent = 'Type a folder, or Browse to one.'; err.hidden = false; }
        input?.focus();
        return;
    }
    const btn = document.getElementById('open-folder-submit');
    if (btn) btn.disabled = true;
    try {
        const server = document.getElementById('open-folder-modal')?.dataset.server || '';
        const { ok, body } = await send('POST', path, server, opts.create ? { create: true } : {});
        if (!ok) {
            if (err) { err.textContent = await reasonOf(body, 'Could not pin the folder.'); if (body.missing && !opts.create) offerCreate(err, body.path || path); err.hidden = false; }
            input?.focus();
            return;
        }
        hideOpenFolderModal();
        await loadPinnedFolders();
        window.switchNavTab?.('agents');
        showToast(`${opts.create ? 'Created' : 'Added'} ${body.name || 'the folder'}${opts.create ? ' and added it' : ''} to your list: start an agent or a terminal in it from its menu`);
        await showFolderActions(body.path || path, server); // the path the computer pinned (it takes ~ and answers the full one)
    } catch {
        if (err) { err.textContent = 'Could not reach Coral.'; err.hidden = false; }
    } finally {
        syncOpenFolderServer(); // the button is on again unless this computer cannot take it
    }
}
