/* Group presses live outside any table, so a redraw between press and lift keeps the action. */
let installed = false;
export function watchGroups(groupActions) {
    if (installed) return; installed = true;
let lastTap = { id: '', at: -1e9 }; // the last group-heading tap the pointer path handled (every table draws again after a toggle, so this outlives the table that heard it)

// ── A group heading's controls: the button that opens and shuts its rows (a task's, #14441/#14483) and its Story control (#14444) ──
// Taken from the DOCUMENT, not from a handler on the button or on one table: the page draws its table again while a finger is down (a poll, a read landing), and the new table (a new tbody and a new button) is what the finger is lifted over; the
// browser then sends the click to the two elements' common parent, so no handler on either ever hears it. The press and the lift are matched by the control's id (the group's key and which control it is: data-group-key, data-group-control),
// and the action that is current for that id (registered at every draw, by whichever table drew last) runs. The press state lives here, outside every table, so it outlives the table that saw the press. A lift over another group, or
// after a drag past the tap distance, is not a tap; a click that follows a tap this path already took is not a second one; a keyboard press (a click with no pointer) is taken by the click path.
let pressedGroup = null; // `${groupKey}|${toggle|story}` -> the action of the control as it was last drawn
const TAP_DISTANCE = 12;
const controlOf = e => { const b = e.target && e.target.closest && e.target.closest('[data-group-control]'); return b && b.dataset.groupKey ? b : null; };
const controlId = b => `${b.dataset.groupKey}|${b.dataset.groupControl}`;
// Only the primary button (a left click, a touch, a pen tip) is a tap: a right or middle click did not press the button before and must not now (the browser sends those as contextmenu / auxclick, never click).
const primary = e => e.button === 0 && e.isPrimary !== false;
let rejectedAt = -1e9; // the last press that turned out NOT to be a tap (a drag past the distance, or a lift over another control): the click the browser may still send for it is not a toggle either
document.addEventListener('pointerdown', e => { if (!primary(e)) { pressedGroup = null; return; } const b = controlOf(e); pressedGroup = b ? { id: controlId(b), x: e.clientX, y: e.clientY } : null; }, true);
document.addEventListener('pointercancel', () => { if (pressedGroup) rejectedAt = performance.now(); pressedGroup = null; }, true);
document.addEventListener('pointerup', e => {
    const d = pressedGroup; pressedGroup = null;
    if (!d || !primary(e)) return;
    const b = controlOf(e), tap = !!b && controlId(b) === d.id && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= TAP_DISTANCE;
    if (!tap) { rejectedAt = e.timeStamp; return; } // a drag or a lift elsewhere: nothing toggles, and a click that follows is swallowed below
    const run = groupActions.get(d.id); if (run) { lastTap = { id: d.id, at: e.timeStamp }; run(); }
}, true);
document.addEventListener('click', e => {
    const b = controlOf(e); if (!b) return;
    if (e.detail > 0 && Math.abs(e.timeStamp - rejectedAt) < 600) { e.stopImmediatePropagation(); e.preventDefault(); return; } // the click of a gesture the pointer path refused (a drag released over the same button)
    const id = controlId(b); if (e.detail > 0 && lastTap.id === id && e.timeStamp - lastTap.at < 600) return; // the pointer path already did this tap
    const run = groupActions.get(id); if (run) run();
}, true); // a keyboard press (detail 0), or a click the pointer path did not see

}
