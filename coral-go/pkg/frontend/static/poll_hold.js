/* The Computers page's 5 s poll (task #27091, Beta Tester 1's walk): the list was drawn again on every poll, so an open Hub access dropdown was taken away while the person chose
 * and the keyboard on Add a computer or the sort direction fell to the page. A poll now leaves the list alone while nothing it shows changed, and waits while the person is on a
 * control in it. Both lists (a Hub's, cloud_server_view.js, and a local Coral's, registered_server_view.js) use this. */

/* A poll with new data is drawn even while the keyboard is in the list: the views put focus back on the same control (rememberFocus), so a button, a row or a computer's page
 * keeps it and shows what changed (QA Reviewer 2 on d304e4a6d8: one click on Add a computer stopped every update). A poll waits only for what a redraw takes away: a dropdown
 * that is open (pressed or opened from the keyboard, until a choice, Escape or leaving it) and a text field being typed in. */
const TYPING = 'textarea, [contenteditable=""], [contenteditable="true"], input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=range]):not([type=color]):not([type=file])';
/* A dropdown that closes on the option already chosen sends no change (QA Engineer on 1e42b21a75, task #27169): the hold then lasted until the keyboard left it. It now also ends when the
 * open dropdown is pressed again or picked from with Enter or Space, and at the latest OPEN_MAX_MS after the last press or key on it: a native list picked from with the mouse tells
 * the page nothing, so a poll draws again (focus is put back on the dropdown) once that time is up. */
const OPEN_MAX_MS = 15000;
let openSelect = null, openedAt = 0;
const open = el => { openSelect = el; openedAt = el ? Date.now() : 0; };
if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', e => { const sel = (e.target instanceof Element && e.target.closest('select')) || null; open(sel && sel === openSelect ? null : sel); }, true);
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' || e.key === 'Tab') open(null);
        else if (e.target instanceof HTMLSelectElement && e.target === openSelect && (e.key === ' ' || e.key === 'Enter')) open(null);
        else if (e.target instanceof HTMLSelectElement && [' ', 'Enter', 'ArrowDown', 'ArrowUp', 'F4'].includes(e.key)) open(e.target);
    }, true);
    for (const k of ['change', 'focusout']) document.addEventListener(k, e => { if (e.target === openSelect) open(null); }, true);
}
const isOpen = a => a === openSelect && Date.now() - openedAt < OPEN_MAX_MS;

/** True when the person is choosing in an open dropdown or typing in a field of the list: the poll leaves it alone now, and the list is drawn once, with again({ poll: true }),
 * when the choice is made or the keyboard leaves it. */
export function heldByPerson(host, again) {
    const a = document.activeElement;
    const held = !!host && !!a && a !== document.body && host.contains(a) && (isOpen(a) || a.matches(TYPING));
    if (!held) { host?._pollRelease?.(); return false; } // a hold that ended without an event (the dropdown closed on its own choice): this draw is the one it waited for
    if (!host._pollHeld) {
        host._pollHeld = true;
        const release = () => { host.removeEventListener('focusout', go); host.removeEventListener('change', end); host._pollHeld = false; host._pollRelease = null; };
        const end = () => { release(); queueMicrotask(() => again({ poll: true })); };
        const go = e => { if (e.relatedTarget && host.contains(e.relatedTarget)) return; end(); };
        host._pollRelease = release;
        host.addEventListener('focusout', go); if (a === openSelect) host.addEventListener('change', end);
    }
    return true;
}

/** A tracker of the markup last put on screen: same(markup, poll) is true when a poll built what is already there (the new nodes are dropped); any other draw becomes the one on screen. */
export function drawnMarkup() {
    let last = null;
    return (markup, poll, host) => {
        const m = markup.replace(/dt-(?:sort|cols-hidden|mail-more)-[a-z0-9]+/g, 'dt-id'); // ids the table makes new on each build (data_table.js) are not something the list shows
        if (poll && m === last && host?.childElementCount) return true;
        last = m; return false;
    };
}

/** The controller asks canRefresh() just before each poll: a view notes it there and its next draw after the data arrives is a poll's. */
export function pollMark() {
    let asked = false, next = false;
    return { asked() { asked = true; }, arrived() { next = asked; asked = false; }, take() { const p = next; next = false; return p; } };
}
