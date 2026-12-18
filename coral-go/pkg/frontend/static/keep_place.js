// Task #26696: nothing moves while you read. sidebar_groups.js records, before a redraw, each scroller's place and every shown row's key and top; this finds the first row that
// was in view again and holds it where it was, so a chat that comes in above does not move the one being read (a row that went leaves the scrollTop number). A table's rows can
// mount after the draw, and row modes settle in a microtask, leaving the scroller too short at first (All chats went back to the top): the place is put back as the rows change,
// until the person scrolls or presses a key, another folder opens, or 3 s pass.
const KEYED = 'tr[data-key],.ir-row[data-row-key],[data-place-key]', STOP_ON = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
const topOf = e => (e === document.scrollingElement ? 0 : e.getBoundingClientRect().top);
let stopLast = null;

function putBack([e, n, top, rows], host) {
    const keyOf = r => r.dataset.key ?? r.dataset.rowKey ?? r.dataset.placeKey;
    // Rows by key, in page order, and only the rows of a key looked up are measured, each once a call: it runs on each rows change for 3 s, a key looked up row by row was 312 x
    // the recorded rows, and measuring every row was slower still (task #27652)
    const byKey = new Map(), seen = new Map();
    for (const r of host.querySelectorAll(KEYED)) { const k = keyOf(r), l = byKey.get(k); if (l) l.push(r); else byKey.set(k, [r]); }
    const shownOf = key => { let l = seen.get(key); if (!l) seen.set(key, l = (byKey.get(key) || []).filter(r => r.getClientRects().length)); return l; };
    const here = key => shownOf(key).length > 0;
    // The first row that was in view; when it is no longer shown (answered or withdrawn while a review window was open), the next recorded row that is, so the list does not
    // keep the old scrollTop number and take the long jump (task #27114)
    let at = rows.findIndex(([, t]) => t >= top - 0.5);
    // Anchor the clipped Needs you row too: late arrivals can sort immediately
    // below it. If the next full row left, keep the review-close fallback (#27114).
    const clipped = (at < 0 ? rows.length : at) - 1;
    if (rows[clipped]?.[2] > top + 0.5 && (at < 0 || here(rows[at][0]))) at = clipped;
    const first = at;
    if (at >= 0) while (at < rows.length && !here(rows[at][0])) at++;
    // All of those left at once (a bulk cancel at the list's end, with no pointed row): the nearest row above (#27249)
    if (first > 0 && at === rows.length) for (at = first - 1; at > 0 && !here(rows[at][0]);) at--;
    const read = rows[at];
    // A key can show twice (a task in two goals' groups, which rebuild lazily): the copy that keeps the page nearest where it was, never one more than a screen away, so a
    // rebuild that mounts or drops a far copy cannot send the reader 25,000 px off (task #26775); with no near copy the scrollTop number stays
    let want = n, best = e.clientHeight + 1;
    const copies = [];
    if (read) for (const r of shownOf(read[0])) {
        const w = e.scrollTop + r.getBoundingClientRect().top - topOf(e) - (read[1] - top);
        copies.push([w, r]);
        if (Math.abs(w - n) < best) { best = Math.abs(w - n); want = w; }
    }
    // More than a screen of rows came in above the one read (questions posted while a review window was open, drawn at once on close: task #27053): its only copy is followed
    // when a row recorded beside it is still the same distance from it, so the same stretch of the list moved; rows leaving elsewhere do not matter. A far copy left after a
    // rebuild dropped the near one sits among other rows
    if (want === n && copies.length === 1 && Math.abs(copies[0][0] - n) > e.clientHeight) {
        const y = copies[0][1].getBoundingClientRect().top;
        if ([rows[at - 1], rows[at + 1], rows[at + 2]].some(b => b && shownOf(b[0]).some(r => Math.abs(r.getBoundingClientRect().top - y - (b[1] - read[1])) < 1))) want = copies[0][0];
    }
    if (Math.abs(e.scrollTop - want) >= 1) e.scrollTop = want;
    set.set(e, e.scrollTop);
}
const set = new WeakMap(); // the scrollTop this module last left each scroller at

export const letGo = () => stopLast?.(); // a page that moves on ends the hold on the place it left (tasks #27056, #27062)
export const dropWaiting = host => waiting.delete(host); // a page that turned to another (a goal opened or closed) drops the draw of the old one that waited for the finger (task #27062)

export function follow(host, scrolls) {
    stopLast?.();
    // a mouse resting on the list (inbox_sidebar.js marks it): the row under it is the one held, so a row that arrives or moves above it cannot slide another under it (task #27056)
    const k = host.dataset.pointerRests && host.dataset.pointerKey;
    if (k) scrolls = scrolls.map(([e, n, top, rows, sel]) => { const at = rows.findIndex(([x]) => x === k); return [e, n, top, at > 0 ? [...rows.slice(at), ...rows.slice(0, at).reverse()] : rows, sel]; }); // when it leaves, the next row, then the nearest above, as in placeOf (task #27214)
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

// Task #26990 (the phone scroll walk's M1): a page that draws its own rows (a team's Tasks, Goals, Needs you and Artifacts tabs) keeps the reader's place the same way: keepPlace(host, draw)
// notes each scroller's place and the rows on screen, draws, and holds the row that was read where it was. While a finger is on the page (or a pointer is pressed on it) the draw waits
// until it lifts, so no row moves or re-sorts under it; then it draws once. A press older than 10 s, or on something that has left the page, holds nothing.
function placeOf(host) {
    // The rows from the one under a resting mouse on: that is the row being read, and a row coming in between it and the top one must not push it from under the pointer (#27098).
    // A touch screen's :hover sticks to the last tap, so it is a mouse's alone.
    const all = [...host.querySelectorAll(KEYED)].filter(r => r.getClientRects().length), under = matchMedia('(hover: hover)').matches ? all.findIndex(r => r.matches(':hover')) : -1;
    // The rows above the pointed one come last, nearest first: they are held only when it and every row below it have left (#27122)
    const rows = (under > 0 ? [...all.slice(under), ...all.slice(0, under).reverse()] : all).map(r => [r.dataset.key ?? r.dataset.rowKey ?? r.dataset.placeKey, r.getBoundingClientRect().top]), out = [];
    for (let e = host; e; e = e.parentElement) if (e.scrollTop > 0) out.push([e, e.scrollTop, e.getBoundingClientRect().top, rows]);
    const page = document.scrollingElement;
    if (page?.scrollTop > 0 && !out.some(([e]) => e === page)) out.push([page, page.scrollTop, 0, rows]);
    for (const box of host.querySelectorAll('.dt-box')) if (box.scrollTop > 0) out.push([box, box.scrollTop, box.getBoundingClientRect().top, rows, '.dt-box']); // a table's own box, built again with the table
    return out;
}
let press = null;
const waiting = new Map(); // a page -> the draw that waits for the finger
const pressedIn = host => !!press && Date.now() - press.at < 10000 && press.el.isConnected && host.contains(press.el);
function lifted(e) {
    if (!press || (e?.type === 'pointercancel' && e.pointerType === 'touch')) return; // a touch scroll cancels the pointer while the finger is still down: its touchend lifts it (task #27062)
    press = null;
    setTimeout(() => { for (const [host, draw] of [...waiting]) { waiting.delete(host); if (host.isConnected) keepPlace(host, draw); } }, 0); // after the click of this very press
}
if (typeof document !== 'undefined') {
    const down = e => { if (e.target instanceof Element) press = { el: e.target, at: Date.now() }; };
    document.addEventListener('touchstart', down, { capture: true, passive: true });
    document.addEventListener('pointerdown', down, true);
    for (const k of ['touchend', 'touchcancel', 'pointerup', 'pointercancel']) document.addEventListener(k, lifted, true);
    window.addEventListener('blur', lifted);
}

export function keepPlace(host, draw) {
    if (!host) return draw();
    if (pressedIn(host)) {
        if (!waiting.has(host)) setTimeout(function again() { if (!waiting.has(host)) return; if (pressedIn(host)) { setTimeout(again, 300); return; } const later = waiting.get(host); waiting.delete(host); if (host.isConnected) keepPlace(host, later); }, 300); // interval-ok: a lift that never comes is not waited for past 10 s
        waiting.set(host, draw);
        return undefined;
    }
    waiting.delete(host);
    const place = placeOf(host);
    try { return draw(); } finally {
        const now = place.map(([e, ...rest]) => [rest[3] ? host.querySelector(rest[3]) || e : e, ...rest.slice(0, 3)]).filter(([e]) => e.isConnected);
        for (const [e, top] of now) if (Math.abs(e.scrollTop - top) >= 1) e.scrollTop = top;
        if (now.length) follow(host, now);
    }
}
