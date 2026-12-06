/* The drop of a dragged agent row: the new order of its group, saved, and the list drawn again. Moved as it was out of session_rows.js (its drag listeners stay there) so the start path
 * does not carry it (task #24652); the drop handler loads it on a drop and passes the dragged row's session id. */
import { _saveSessionOrder } from './list_order.js';
import { redrawLiveList } from './list_hooks.js';

export function dropRow(list, item, sid) {
    const group = item.dataset.group;
    const draggedEl = list.querySelector(`[data-session-id="${sid}"]`);
    if (!draggedEl || draggedEl.dataset.group !== group) return;

    // Gather current order of session_ids in this group
    const groupItems = [...list.querySelectorAll(".session-group-item")].filter(el => el.dataset.group === group);
    const ids = groupItems.map(el => el.dataset.sessionId);

    // Remove dragged from its position and insert before drop target
    const fromIdx = ids.indexOf(sid);
    const toIdx = ids.indexOf(item.dataset.sessionId);
    if (fromIdx === -1 || toIdx === -1) return;

    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, sid);

    // Save all session IDs in current DOM order (preserves other groups)
    const allItems = [...list.querySelectorAll(".session-group-item")];
    const allIds = allItems.map(el => el.dataset.sessionId);
    // Replace the current group's IDs with the reordered ones
    const groupSet = new Set(ids);
    const merged = [];
    let groupInserted = false;
    for (const sid of allIds) {
        if (groupSet.has(sid)) {
            if (!groupInserted) {
                merged.push(...ids);
                groupInserted = true;
            }
        } else {
            merged.push(sid);
        }
    }
    if (!groupInserted) merged.push(...ids);

    // Save and re-render
    _saveSessionOrder(merged);
    redrawLiveList();
}
