/* The agent list's Display expander (#4947): the ☰ button opens a panel in place, under the search (VS Code style, not a popover), holding the list's filters and sort and the display
 * options. Closed, a filter that is on is told by a dot on the button. The same markup is in the sidebar and on the phone's Agents page, so
 * everything here finds its parts by data attributes:
 *   [data-display-button]   the ☰ toggle (aria-expanded, aria-controls the panel)
 *   [data-display-panel]    the panel
 * The open or shut state is the person's, kept in this browser. */
import { browserLocal } from './safe_storage.js';
import { setHidden, setAttr } from './dom_write.js';
import { importOnce } from './import_once.js';

/** Said when the panel opens: the list's filter bar, which is not drawn while the panel stays shut (agent_list_bar.js, #4995), draws itself then. */
export const DISPLAY_PANEL_OPEN = 'coral:display-panel-open';

const KEY = 'coral_display_panel_open';

/** Every header that holds a Display expander: each tab's sidebar header (#7443) and the phone's. */
function allHeaders() { return [...document.getElementsByClassName('sidebar-header'), ...document.getElementsByClassName('mobile-list-header')]; }

/** The elements of the AGENT list's header (the sidebar's Agents pane and the phone's), found inside the headers, not by an attribute selector over the whole
 *  page: the list's render asks for them every time, and the page (with a long chat in it) has thousands of nodes (#4990). The other tabs' headers (data-header) are not the agent list's. */
export function inListHeaders(selector) {
    const out = [];
    for (const h of allHeaders()) if (!h.dataset.header || h.dataset.header === 'agents') out.push(...h.querySelectorAll(selector));
    return out;
}

// The phone's panel is a bottom sheet over the list (task #26286): it opens for one visit, never from a stored state; display_sheet.js (lazy) keeps Back, a tap outside and Escape.
let sheet = false;
export function setSheet(open) { sheet = open; syncDisplayPanels(); }

export function isDisplayPanelOpen() { return sheet || browserLocal.get(KEY) === '1'; }

/** Applies the stored state to every copy of the expander (called after the phone's header is built and after every list render). Each copy is
 *  looked for inside its own header (the sidebar's and the phone's), never over the whole page: this runs on every list render (#4985's budget). */
export function syncDisplayPanels() {
    for (const h of allHeaders()) {
        const open = h.classList.contains('mobile-list-header') ? sheet : browserLocal.get(KEY) === '1';
        for (const b of h.querySelectorAll('[data-display-button]')) setAttr(b, 'aria-expanded', open);
        h.classList.toggle('sheet-open', open); // css/group_by.css lifts the phone's header above the nav while its sheet is open (task #26337)
        const gone = h.querySelector('[data-display-button]')?.hidden === true; // a tab with no Display button has no panel: the Inbox's Saved filters do not stay open under Needs you (#10817)
        for (const p of h.querySelectorAll('[data-display-panel]')) setHidden(p, !open || gone);
    }
}

export function toggleDisplayPanel(button) {
    const phone = button?.closest('.mobile-list-header'), open = phone ? !sheet : browserLocal.get(KEY) !== '1';
    if (phone) { sheet = open; importOnce('./display_sheet.js').then(m => m.sheetChanged(open, button)); } else browserLocal.set(KEY, open ? '1' : '0');
    syncDisplayPanels();
    if (open) document.dispatchEvent(new Event(DISPLAY_PANEL_OPEN));
    // Opening puts the keyboard in the panel's first control; closing leaves it on the button that was used.
    if (open) button?.closest('.sidebar-header, .mobile-list-header')?.querySelector('[data-display-panel] :is(select, input, button):not([hidden])')?.focus();
}

/** Escape in the panel or on its button closes it and returns to the button. */
export function displayPanelKey(event) {
    if (event.key !== 'Escape') return;
    const header = event.target.closest?.('.sidebar-header, .mobile-list-header'), panel = header?.querySelector('[data-display-panel]'); // from anywhere in the header, the Display button too (#15174: Escape on the button left it open)
    if (!panel || panel.hidden) return;
    event.preventDefault();
    browserLocal.set(KEY, '0'); sheet = false;
    syncDisplayPanels();
    header.querySelector('[data-display-button]')?.focus();
}
