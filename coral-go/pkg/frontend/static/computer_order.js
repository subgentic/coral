/* The person's own order of their computers (#27126), lazy: the list asks for it once there are two or more (render.js). Saved as `computer_order` (a JSON list of computer ids, first at the top) through
 * PUT /api/settings, like the teams' group_order. A computer that is not listed (a new one) goes last, in the order it arrived; a removed one drops out at the next save.
 * The pure readers (server_status.js serversShown, launch_server.js pickerOptions and the other lists) reach it through state.computerOrder, so they stay DOM-free and the start path carries none of this. */
import { state } from './state.js';
import { escapeAttr, escapeHtml } from './html_escape.js';
import { importOnce } from './import_once.js';
import { browserLocal } from './safe_storage.js';
import { redrawLiveList, liveListEl } from './list_hooks.js';
import { showToast } from './notifications.js';
import { registerActions } from './actions.js';
import { _openServerDetails } from './server_rows.js';
import { serversShown, serverLabel } from './server_status.js';

// A Hub from before it knew the setting answers 400 unknown_setting: the order is then kept in this browser (LOCAL_KEY) until a save is accepted.
const LOCAL_KEY = 'coral-computer-order';
const saved = () => { try { const v = JSON.parse(browserLocal.get(LOCAL_KEY) || state.settings.computer_order || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

/** `rows` in the saved order; the rest keep the order they came in, after it. */
function sort(rows, idOf = r => r.id) {
    const order = saved();
    if (!order.length) return rows;
    const at = r => { const i = order.indexOf(String(idOf(r))); return i < 0 ? order.length : i; };
    return [...rows].sort((a, b) => at(a) - at(b));
}

/** Move up / Move down for the computer's ⋯ menu. */
function menuItems(id) {
    const ids = serversShown().map(e => e.id), at = ids.indexOf(id);
    if (at < 0 || ids.length < 2) return '';
    const button = (dir, label, off) => `<button type="button" class="btn server-launch-btn" data-on-click="computer-move" data-computer="${escapeAttr(id)}" data-computer-move="${escapeAttr(dir)}"${off ? ' disabled aria-disabled="true"' : ''}>${escapeHtml(label)}</button>`;
    return `<div class="server-launch-actions" role="group" aria-label="Order of the computers">${button('up', 'Move up', at === 0)}${button('down', 'Move down', at === ids.length - 1)}</div>`;
}

// Its own PUT, with nothing else in it: a Hub that refuses the key loses no other setting with it.
async function save(ids) {
    const value = JSON.stringify(ids.filter(id => /^[A-Za-z0-9_-]{1,64}$/.test(id)).slice(0, 200)); // ids only, as the Hub takes them
    const before = [state.settings.computer_order, browserLocal.get(LOCAL_KEY)];
    state.settings.computer_order = value;
    browserLocal.set(LOCAL_KEY, value); // drawn at once from here; removed once the server has it
    redrawLiveList();
    try {
        const r = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ computer_order: value }) });
        if (r.ok) { browserLocal.remove(LOCAL_KEY); return true; }
        if (r.status === 400 && /unknown_setting/.test(await r.text())) return true;
        throw new Error(String(r.status));
    } catch {
        state.settings.computer_order = before[0];
        if (before[1] === null) browserLocal.remove(LOCAL_KEY); else browserLocal.set(LOCAL_KEY, before[1]);
        redrawLiveList();
        showToast('Could not save the order of the computers.', true);
        return false;
    }
}

/** Put computer `id` at place `to` among the computers shown, and save. */
async function moveTo(id, to) {
    const ids = serversShown().map(e => e.id), at = ids.indexOf(id);
    if (at < 0 || to < 0 || to >= ids.length || to === at) return;
    ids.splice(at, 1);
    ids.splice(to, 0, id);
    _openServerDetails.delete(id); // the menu closes, as a team's does
    const ok = await save(ids);
    // the menu button takes the focus back either way: after a failed save too, a keyboard user stays on the computer
    requestAnimationFrame(() => liveListEl()?.querySelector(`[data-server-group="${CSS.escape(id)}"] .server-group-more-btn`)?.focus({ preventScroll: true }));
    if (!ok) return;
    const words = `Moved ${serverLabel(id)} to ${to + 1} of ${ids.length}`;
    importOnce('./kbd_actions.js').then(m => m.announce(words)).catch(() => {});
}

function onMove(el) {
    const id = el.dataset.computer, at = serversShown().findIndex(e => e.id === id);
    const details = el.closest('details');
    if (details) details.open = false;
    moveTo(id, at + (el.dataset.computerMove === 'up' ? -1 : 1));
}
registerActions({ 'computer-move': onMove });

// Drag a computer's row onto another to take its place (a mouse's way; Move up / Move down is the keyboard's and the phone's).
let dragged = null;
const rowOf = e => e.target?.closest?.('li[data-server-group]');
document.addEventListener('dragstart', e => { const row = rowOf(e); dragged = row && e.target === row ? row.dataset.serverGroup : null; if (dragged) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragged); } });
document.addEventListener('dragover', e => { if (dragged && rowOf(e)) e.preventDefault(); });
document.addEventListener('drop', e => {
    const row = dragged && rowOf(e);
    if (!row) return;
    e.preventDefault();
    moveTo(dragged, serversShown().findIndex(x => x.id === row.dataset.serverGroup));
    dragged = null;
});
document.addEventListener('dragend', () => { dragged = null; });

state.computerOrder = { sort, menuItems };
redrawLiveList();
