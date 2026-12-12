/* Settings' history entries (task #25903, the Operator: "Cmd+[ and Cmd+] should go back and forth through the history of actions"). Loaded when Settings first opens (settings_dialog.js), not at
 * start: one entry for the dialog, then one per section the person picks, so Back returns to the section before and, from the first, closes Settings on the page it was opened over (it used to
 * stay open while the page under it changed). Closed by itself (X, Escape, Save, a link out), it gives its entries back (overlay_hold.js), so the next Back is the page before.
 * The arrow keys through the tabs take no entry: only a click on a section's tab does. */
import { pushOverlay, popOverlay } from './overlay_history.js';
import { importOnce, loadedModule } from './import_once.js';

const entries = [];
const open = () => document.getElementById('settings-modal')?.style.display === 'flex';
const shown = () => document.querySelector('#settings-tabs [aria-selected="true"]')?.id;
let stepping = false;

/** Settings opened (or a section asked for while it is open). */
export function opened() {
    importOnce('./overlay_hold.js').catch(() => {}); // loaded by the time Settings closes: a page write right after the close waits for its Back
    const tabs = document.getElementById('settings-tabs');
    if (tabs && !tabs.dataset.history) {
        tabs.dataset.history = '1';
        tabs.addEventListener('click', e => { // capture: the section shown before the tab's own click shows the new one
            const was = shown();
            if (!stepping && was && e.target.closest('[role=tab]')) setTimeout(() => { if (shown() !== was) picked(was); });
        }, true);
    }
    if (entries.length || !open()) return;
    entries.push(pushOverlay(() => { entries.length = 0; window.hideSettingsModal?.(true); }));
}

// Closed by itself: its entries go. One listener for every open, not one per open (task #26000: 80 agent switches with Settings opened every fourth grew the page's listeners).
document.addEventListener('coral:settings-closed', () => {
    const ids = entries.splice(0), hold = loadedModule('./overlay_hold.js');
    if (!ids.length) return;
    if (hold) hold.popOverlays(ids); else for (const id of ids.reverse()) popOverlay(id);
});

/** The person picked another section: Back shows `was` again (its tab clicked, without a new entry). */
function picked(was) {
    if (!entries.length || !open()) return;
    const me = pushOverlay(() => { entries.splice(entries.indexOf(me), 1); stepping = true; document.getElementById(was)?.click(); stepping = false; });
    entries.push(me);
}
