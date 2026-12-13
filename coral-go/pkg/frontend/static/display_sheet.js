/* The phone's Group and filter panel as a bottom sheet (task #26286), loaded on its first open: Back, a tap outside and Escape close it. display_panel.js flips the state; this keeps the rest. */
import { setSheet } from './display_panel.js';
import { pushOverlay, popOverlay } from './overlay_history.js';

let overlay = 0, opener = null;
function stop() { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); const id = overlay; overlay = 0; return id; }
function close(popped) { const id = stop(); setSheet(false); if (id && !popped) popOverlay(id); }
function outside(e) {
    if (e.target.closest?.('[data-display-panel], [data-display-button]')) return;
    close();
    const eat = ev => { ev.preventDefault(); ev.stopPropagation(); }; // the tap that dismisses the sheet is not also a tap on what is under it
    const off = () => { document.removeEventListener('click', eat, true); document.removeEventListener('pointerdown', off, true); }; // the next tap's own click is its own
    document.addEventListener('click', eat, { capture: true, once: true }); document.addEventListener('pointerdown', off, true); setTimeout(off, 600);
}
function escape(e) { if (e.key === 'Escape' && e.target.closest?.('.mobile-list-header')) { e.preventDefault(); close(); opener?.focus(); } } // closing leaves the keyboard on the button that opened it

export function sheetChanged(open, button) {
    const id = stop();
    if (!open) { if (id) popOverlay(id); return; }
    opener = button; overlay = pushOverlay(() => close(true));
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape, true);
}
