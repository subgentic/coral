/* Task #26991: a list a row was opened from is where the reader left it when they come back, by the browser's Back (a phone's Back) or the page's own arrow: the list's scrollers at
 * their places, the opened row at the same height on the screen and the keyboard on it. The place is noted under the list's name when the row opens and spent when the list is shown
 * again. A list drawn again as its data arrives is held for about two seconds, until the person scrolls, taps or presses a key. */
const places = new Map(), STOP = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
const KEYS = ['taskId', 'goalId', 'rowKey', 'key'];
const shown = n => !!n?.isConnected && n.getClientRects().length > 0;

/** Notes where `row` is, under `list` (the list's name: 'team:<team>:tasks', 'group:<group>'). */
export function noteBack(list, row) {
    row = row?.closest?.('[data-task-id], [data-goal-id], [data-row-key], tr[data-key]');
    if (!list || !shown(row)) return;
    const k = KEYS.find(x => row.dataset[x] !== undefined), attr = 'data-' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    const scrolls = [];
    for (let e = row.parentElement; e; e = e.parentElement) if (e.scrollTop > 0) scrolls.push([e, e.scrollTop]);
    const page = document.scrollingElement; if (page?.scrollTop > 0 && !scrolls.some(([e]) => e === page)) scrolls.push([page, page.scrollTop]);
    places.set(list, { sel: `${row.tagName.toLowerCase()}[${attr}="${CSS.escape(row.dataset[k])}"]`, y: row.getBoundingClientRect().top, scrolls });
}

/** The list named `list` is on screen again (inside `host`): its noted place is put back, once. True when there was one. */
export function putBack(list, host) {
    const p = places.get(list); places.delete(list);
    if (!p || !host) return false;
    let frames = 120, steady = 0, stop = false, focused = false;
    const off = () => { stop = true; for (const t of STOP) host.removeEventListener(t, off, true); };
    for (const t of STOP) host.addEventListener(t, off, { capture: true, passive: true });
    const step = () => {
        if (stop || --frames < 0 || steady >= 20) { off(); return; }
        let moved = false;
        for (const s of p.scrolls) if (Math.abs(s[0].scrollTop - s[1]) >= 1) { s[0].scrollTop = s[1]; moved = true; }
        const row = [...host.querySelectorAll(p.sel)].find(shown);
        if (row) {
            const d = row.getBoundingClientRect().top - p.y, near = p.scrolls[0];
            if (near && Math.abs(d) >= 1) { near[0].scrollTop += d; near[1] = near[0].scrollTop; moved = true; } // the rows above came back taller or shorter: the opened row is what stays put
            const a = document.activeElement, target = row.matches('button, a, [tabindex]') ? row : row.querySelector('.ir-name, .dt-primary, .goal-decision-toggle, button, a') || row;
            if (!focused || !a || a === document.body) { if (!target.matches('button, a, [tabindex]')) target.tabIndex = -1; target.focus({ preventScroll: true }); focused = true; } // once, and again only if a redraw dropped it to the page
        }
        steady = moved || !row ? 0 : steady + 1;
        requestAnimationFrame(step);
    };
    step();
    return true;
}
