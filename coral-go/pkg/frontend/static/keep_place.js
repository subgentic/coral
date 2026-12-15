// Task #26696: nothing moves while you read. sidebar_groups.js records, before a redraw, each scroller's place and every shown row's key and top; this finds the first row that
// was in view again and holds it where it was, so a chat that comes in above does not move the one being read (a row that went leaves the scrollTop number). A table's rows can
// mount after the draw, and row modes settle in a microtask, leaving the scroller too short at first (All chats went back to the top): the place is put back as the rows change,
// until the person scrolls or presses a key, another folder opens, or 3 s pass.
const KEYED = 'tr[data-key],.ir-row[data-row-key]', STOP_ON = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
const topOf = e => (e === document.scrollingElement ? 0 : e.getBoundingClientRect().top);
let stopLast = null;

function putBack([e, n, top, rows], host) {
    const at = rows.findIndex(([, t]) => t >= top - 0.5), read = rows[at], nth = read ? rows.slice(0, at).filter(([k]) => k === read[0]).length : 0; // a key a list shows twice (a file in two groups): the same copy
    const now = read && [...host.querySelectorAll(KEYED)].filter(r => (r.dataset.key ?? r.dataset.rowKey) === read[0] && r.getClientRects().length && (read[2] == null || r.closest('[data-goal-key]')?.dataset.goalKey === read[2]))[read[2] == null ? nth : 0];
    const want = now ? e.scrollTop + now.getBoundingClientRect().top - topOf(e) - (read[1] - top) : n;
    if (Math.abs(e.scrollTop - want) >= 1) e.scrollTop = want;
    set.set(e, e.scrollTop);
}
const set = new WeakMap(); // the scrollTop this module last left each scroller at

export function follow(host, scrolls) {
    stopLast?.();
    const group = host.dataset.group, again = () => { if (host.dataset.group !== group) stop(); else for (const p of scrolls) putBack(p, host); };
    const mo = new MutationObserver(again), t = setTimeout(() => stop(), 3000); // interval-ok: one bounded wait for the rows a table mounts after its draw, not a poll
    function stop() { mo.disconnect(); clearTimeout(t); for (const k of STOP_ON) host.removeEventListener(k, stop); for (const w of where) w.removeEventListener('scroll', moved); if (stopLast === stop) stopLast = null; }
    mo.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    for (const k of STOP_ON) host.addEventListener(k, stop, { passive: true });
    // any other scroll ends it too (a row scrolled into view by the keyboard or a test), but not the browser stopping short at the bottom while the rows are not drawn yet
    const moved = () => { for (const [e] of scrolls) if (Math.abs(e.scrollTop - (set.get(e) ?? e.scrollTop)) >= 1 && e.scrollTop < e.scrollHeight - e.clientHeight - 1) return stop(); };
    const where = [...new Set(scrolls.map(([e]) => (e === document.scrollingElement ? window : e)))];
    for (const w of where) w.addEventListener('scroll', moved, { passive: true });
    stopLast = stop;
    again();
}
