/* The Computers page's 5 s poll (task #27091, Beta Tester 1's walk): the list was drawn again on every poll, so an open Hub access dropdown was taken away while the person chose
 * and the keyboard on Add a computer or the sort direction fell to the page. A poll now leaves the list alone while nothing it shows changed, and waits while the person is on a
 * control in it. Both lists (a Hub's, cloud_server_view.js, and a local Coral's, registered_server_view.js) use this. */

/** True when the person is on a control in the list: the poll leaves it alone now, and the list is drawn once, with again({ poll: true }), when the keyboard leaves it. */
export function heldByPerson(host, again) {
    const a = document.activeElement;
    if (!host || !a || a === document.body || !host.contains(a)) return false;
    if (!host._pollHeld) {
        host._pollHeld = true;
        const go = e => { if (e.relatedTarget && host.contains(e.relatedTarget)) return; host.removeEventListener('focusout', go); host._pollHeld = false; queueMicrotask(() => again({ poll: true })); };
        host.addEventListener('focusout', go);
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
