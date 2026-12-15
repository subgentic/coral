/* Drag a team's row by its grip, or press Alt+Up / Alt+Down on it (task #26577), lazy. One listener set per list element, whatever draws the rows (the Teams view, the Inbox Teams folder).
 * A grip is a real button, so the keyboard reaches it: Alt+Up / Alt+Down on the grip or on the row's own buttons moves the team one place, and the menu's Move up / Move down do the same. On a phone the grip is the one
 * part that does not scroll (touch-action: none, on the grip only), so the list still scrolls under a finger; the menu items are the other way. The drop place is a line over the row the pointer is on. A redraw
 * while a row is carried is held back (dragging()) and drawn when the drop is over. */
import { loadStyles } from './lazy_styles.js';
import { escapeAttr } from './html_escape.js';
await loadStyles('team_drag.css');
let carried = null;
export const dragging = () => !!carried;

const wired = new WeakSet();
/** list: the element the rows are in; rowSel: a team's row inside it; keyOf(row): its team key; keys(): the keys drawn, top to bottom; move(key, index): put it there (a promise). */
export function enableTeamDrag(list, { rowSel, keyOf, keys, move, redraw }) {
    if (wired.has(list)) return;
    wired.add(list);
    const rowsOf = () => [...list.querySelectorAll(rowSel)];
    const clear = () => { for (const r of list.querySelectorAll('.team-dragging, .team-drop-before, .team-drop-after')) r.classList.remove('team-dragging', 'team-drop-before', 'team-drop-after'); };
    const place = y => { // the index the pointer is at, and the row the line goes by
        const rows = rowsOf(); let idx = rows.length - 1, after = true;
        for (let i = 0; i < rows.length; i++) { const b = rows[i].getBoundingClientRect(); if (y < b.top + b.height / 2) { idx = i; after = false; break; } }
        return { rows, idx, after };
    };
    list.addEventListener('pointerdown', e => {
        const grip = e.target.closest?.('[data-team-grip]');
        if (!grip || e.button > 0 || carried) return;
        const row = grip.closest(rowSel); if (!row) return;
        e.preventDefault();
        carried = { grip, row, key: keyOf(row), y0: e.clientY, moved: false, id: e.pointerId };
        try { grip.setPointerCapture(e.pointerId); } catch { /* a pointer that is gone */ }
    });
    list.addEventListener('pointermove', e => {
        if (!carried || e.pointerId !== carried.id) return;
        if (!carried.moved && Math.abs(e.clientY - carried.y0) < 4) return;
        carried.moved = true; clear();
        carried.row.classList.add('team-dragging');
        const { rows, idx, after } = place(e.clientY), over = rows[idx];
        if (over && over !== carried.row) over.classList.add(after ? 'team-drop-after' : 'team-drop-before');
        carried.idx = idx;
    });
    const end = drop => {
        const c = carried; if (!c) return;
        carried = null; clear();
        try { c.grip.releasePointerCapture(c.id); } catch { /* already released */ }
        if (drop && c.moved && c.idx !== undefined) Promise.resolve(move(c.key, c.idx)).finally(() => redraw?.());
        else redraw?.();
    };
    list.addEventListener('pointerup', e => { if (carried && e.pointerId === carried.id) end(true); });
    list.addEventListener('pointercancel', () => end(false));
    list.addEventListener('keydown', e => {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        const row = e.target.closest?.(rowSel); if (!row) return;
        e.preventDefault();
        const key = keyOf(row), at = keys().indexOf(key), onGrip = !!e.target.closest('[data-team-grip]');
        if (at >= 0) Promise.resolve(move(key, at + (e.key === 'ArrowUp' ? -1 : 1))).then(() => { if (onGrip) list.querySelector(`[data-team-grip][data-team="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }); });
    });
}

const label = name => `Move ${name}: drag it, or press Alt and the up or down arrow`;
/** The grip as HTML (the Teams view draws its rows as a string); key and name are escaped here. */
export const gripHtml = (key, name) => `<button type="button" class="team-grip" data-team-grip data-team="${escapeAttr(key)}" aria-label="Move ${escapeAttr(name)}: drag it, or press Alt and the up or down arrow" title="Drag to move, or Alt+Up and Alt+Down"><span class="material-icons" aria-hidden="true">drag_indicator</span></button>`;
/** A grip button for a team (the Inbox folder appends this node to its row). */
export function gripNode(key, name) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'team-grip'; b.dataset.teamGrip = ''; b.dataset.team = key;
    b.setAttribute('aria-label', label(name)); b.title = 'Drag to move, or Alt+Up and Alt+Down';
    const i = document.createElement('span'); i.className = 'material-icons'; i.setAttribute('aria-hidden', 'true'); i.textContent = 'drag_indicator'; b.append(i);
    return b;
}
