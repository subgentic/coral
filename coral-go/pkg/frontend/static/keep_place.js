// Task #26696: nothing moves while you read. sidebar_groups.js records, before a redraw, each scroller's place and every shown row's key and top; this finds the first row that
// was in view again and holds it where it was, so a chat that comes in above does not move the one being read (a row that went leaves the scrollTop number). A table's rows can
// mount after the draw, and row modes settle in a microtask, leaving the scroller too short at first (All chats went back to the top): the place is put back as the rows change,
// until the person scrolls or presses a key, another folder opens, or 3 s pass.
const KEYED = 'tr[data-key],.ir-row[data-row-key]', STOP_ON = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
const topOf = e => (e === document.scrollingElement ? 0 : e.getBoundingClientRect().top);
let stopLast = null;

function putBack([e, n, top, rows], host) {
    const at = rows.findIndex(([, t]) => t >= top - 0.5), read = rows[at];
    // A key can show twice (a task in two goals' groups, which rebuild lazily): the copy that keeps the page nearest where it was, never one more than a screen away, so a
    // rebuild that mounts or drops a far copy cannot send the reader 25,000 px off (task #26775); with no near copy the scrollTop number stays
    let want = n, best = e.clientHeight + 1;
    if (read) for (const r of host.querySelectorAll(KEYED)) {
        if ((r.dataset.key ?? r.dataset.rowKey) !== read[0] || !r.getClientRects().length) continue;
        const w = e.scrollTop + r.getBoundingClientRect().top - topOf(e) - (read[1] - top);
        if (Math.abs(w - n) < best) { best = Math.abs(w - n); want = w; }
    }
    if (Math.abs(e.scrollTop - want) >= 1) e.scrollTop = want;
    set.set(e, e.scrollTop);
}
const set = new WeakMap(); // the scrollTop this module last left each scroller at

export const letGo = () => stopLast?.(); // a page that moves on ends the hold on the place it left (tasks #27056, #27062)

export function follow(host, scrolls) {
    stopLast?.();
    // a mouse resting on the list (inbox_sidebar.js marks it): the row under it is the one held, so a row that arrives or moves above it cannot slide another under it (task #27056)
    const k = host.dataset.pointerRests && host.dataset.pointerKey;
    if (k) scrolls = scrolls.map(([e, n, top, rows, sel]) => { const at = rows.filter(([x]) => x === k); return [e, n, top, at.length ? at : rows, sel]; });
    for (const [e] of scrolls) set.delete(e); // the place a last follower left is not this one's: the redraw itself may move the scroller
    const group = host.dataset.group, again = () => { if (host.dataset.group !== group || foreign()) stop(); else for (const p of scrolls) putBack(p, host); };
    const mo = new MutationObserver(again), t = setTimeout(() => stop(), 3000); // interval-ok: one bounded wait for the rows a table mounts after its draw, not a poll
    function stop() { mo.disconnect(); clearTimeout(t); for (const k of STOP_ON) host.removeEventListener(k, stop); for (const w of where) w.removeEventListener('scroll', moved); if (stopLast === stop) stopLast = null; }
    mo.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    for (const k of STOP_ON) host.addEventListener(k, stop, { passive: true });
    // a scroll this did not make (the wheel's, a key's, another module's) ends it, checked before each write too: a rows change can come before the scroll event, and writing
    // then took a wheel step back (task #26775); the browser stopping short at the bottom while the rows are not drawn yet is not one
    const foreign = () => scrolls.some(([e]) => Math.abs(e.scrollTop - (set.get(e) ?? e.scrollTop)) >= 1 && e.scrollTop < e.scrollHeight - e.clientHeight - 1);
    const moved = () => { if (foreign()) stop(); };
    const where = [...new Set(scrolls.map(([e]) => (e === document.scrollingElement ? window : e)))];
    for (const w of where) w.addEventListener('scroll', moved, { passive: true });
    stopLast = stop;
    again();
}
