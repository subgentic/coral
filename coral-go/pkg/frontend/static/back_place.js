/* Task #26991: a list a row was opened from is where the reader left it when they come back, by the browser's Back (a phone's Back) or the page's own arrow: the list's scrollers at
 * their places, the opened row at the same height on the screen and the keyboard on it. The place is noted under the list's name when the row opens and spent when the list is shown
 * again. A list drawn again as its data arrives is held for about two seconds, until the person scrolls, taps or presses a key anywhere. A row that does not come back
 * (completed, filtered out) leaves the keyboard to the caller's fallback (task #27019); a list hidden again at once (another tab picked) is left alone (task #27064). */
const places = new Map(), STOP = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
const KEYS = ['taskId', 'goalId', 'rowKey', 'key'];
const shown = n => !!n?.isConnected && n.getClientRects().length > 0;

/** Notes where the row is, under the list's name ("team:<team>:tasks", "group:<group>"). */
export function noteBack(list, row) {
    row = row?.closest?.('[data-task-id], [data-goal-id], [data-row-key], tr[data-key]');
    if (!list || !shown(row)) return;
    const k = KEYS.find(x => row.dataset[x] !== undefined), attr = 'data-' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    const scrolls = [];
    for (let e = row.parentElement; e; e = e.parentElement) if (e.scrollTop > 0) scrolls.push([e, e.scrollTop]);
    const page = document.scrollingElement; if (page?.scrollTop > 0 && !scrolls.some(([e]) => e === page)) scrolls.push([page, page.scrollTop]);
    places.set(list, { sel: `${row.tagName.toLowerCase()}[${attr}="${CSS.escape(row.dataset[k])}"]`, y: row.getBoundingClientRect().top, scrolls });
}

/** Forgets the noted places whose list name starts with the prefix: the reader left those lists another way (task #27019). */
export function dropBack(prefix) { for (const k of places.keys()) if (k.startsWith(prefix)) places.delete(k); }

/** The named list is on screen again, inside the host: its noted place is put back, once. True when there was one. fallback() runs
 * when the row never turns up (its task was completed or filtered out), so the keyboard is not left on the page. */
export function putBack(list, host, fallback) {
    const p = places.get(list); places.delete(list);
    if (!p || !host) return false;
    let frames = 120, steady = 0, stop = false, focused = false, seen = false, inner = null;
    const off = () => { stop = true; for (const t of STOP) document.removeEventListener(t, off, true); };
    for (const t of STOP) document.addEventListener(t, off, { capture: true, passive: true }); // any input on the page: a tab picked, a key pressed elsewhere (task #27019)
    const step = () => {
        if (stop || --frames < 0 || steady >= 20) { const lost = !stop && !seen; off(); if (lost) fallback?.(); return; }
        if (frames < 119 && !shown(host)) { off(); return; } // the list was left at once (another team tab): its place and keyboard stay with it, not with the tab just picked (task #27064)
        let moved = false;
        for (const s of p.scrolls) if (Math.abs(s[0].scrollTop - s[1]) >= 1) { s[0].scrollTop = s[1]; moved = true; }
        const row = [...host.querySelectorAll(p.sel)].find(shown);
        if (row) {
            seen = true;
            const d = row.getBoundingClientRect().top - p.y, near = p.scrolls[0];
            if (near && Math.abs(d) >= 1) { near[0].scrollTop += d; near[1] = near[0].scrollTop; moved = true; } // the rows above came back taller or shorter: the opened row is what stays put
            const a = document.activeElement, target = row.matches('button, a, [tabindex]') ? row : row.querySelector('.ir-name, .dt-primary, .goal-decision-toggle, button, a') || row;
            // once, and again only if a redraw dropped it to the page; not in the first, same-turn pass, so a tab picked in that turn keeps it (task #27064). The keyboard already
            // inside the row stays where the caller put it (Saved puts it on the row's own button: task #27058), and a redraw that drops it goes back to that button, not the row (task #27176)
            if (frames < 119 && a && a !== document.body && row.contains(a)) { focused = true; if (a !== row) inner = ['.ir-name', '.dt-primary'].find(k => a.matches(k)) || inner; }
            else if (frames < 119 && (!focused || !a || a === document.body)) { const t = (inner && row.querySelector(inner)) || target; if (!t.matches('button, a, [tabindex]')) t.tabIndex = -1; t.focus({ preventScroll: true }); focused = true; }
        }
        steady = moved || !row ? 0 : steady + 1;
        requestAnimationFrame(step);
    };
    step();
    return true;
}
