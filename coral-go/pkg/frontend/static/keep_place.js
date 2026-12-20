// Task #26696: nothing moves while you read. sidebar_groups.js records, before a redraw, each scroller's place and every shown row's key and top; this finds the first row that
// was in view again and holds it where it was, so a chat that comes in above does not move the one being read (a row that went leaves the scrollTop number). A table's rows can
// mount after the draw, and row modes settle in a microtask, leaving the scroller too short at first (All chats went back to the top): the place is put back as the rows change,
// until the person scrolls or presses a key, another folder opens, or 3 s pass.
const KEYED = 'tr[data-key],.ir-row[data-row-key],[data-place-key]', STOP_ON = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
const topOf = e => (e === document.scrollingElement ? 0 : e.getBoundingClientRect().top);
let stopLast = null;

// Rows by key, in page order (task #27652: a key looked up row by row was 312 x the recorded rows). follow() keeps one index while the rows stay the same: a refresh that
// patches a row's words or classes leaves it, so the 3 s of putBack calls after a Goals read do not walk all 312 goals' rows again for each scroller and each change (task #27988)
const KEY_ATTRS = ['data-key', 'data-row-key', 'data-place-key'];
const keyOf = r => r.dataset.key ?? r.dataset.rowKey ?? r.dataset.placeKey;
function indexRows(host) {
    const byKey = new Map();
    for (const r of host.querySelectorAll(KEYED)) { const k = keyOf(r), l = byKey.get(k); if (l) l.push(r); else byKey.set(k, [r]); }
    return byKey;
}
// The rows a change added or removed: a node and the keyed rows under it
const keyedIn = n => (n.nodeType !== 1 ? [] : [...(n.matches(KEYED) ? [n] : []), ...n.querySelectorAll(KEYED)]);
// The index brought up to date with a change in place: a refresh that rewrites one goal's row replaces that row, and walking the other 311 goals' rows again for it was the cost
// (task #27988). A row moved within the change is taken out and put back; a key's copies keep page order. A rewritten key rebuilds it; null when the index is better built again (most of the rows went at once).
function updateIndex(byKey, records, host) {
    const out = new Set(), back = new Set();
    for (const r of records) {
        if (r.type === 'attributes') { if (KEY_ATTRS.includes(r.attributeName)) return null; continue; }
        for (const n of r.removedNodes) for (const x of keyedIn(n)) out.add(x);
        for (const n of r.addedNodes) for (const x of keyedIn(n)) back.add(x);
    }
    if (out.size + back.size > 64) return null;
    for (const x of out) { const k = keyOf(x), l = byKey.get(k); if (!l) continue; const i = l.indexOf(x); if (i >= 0) l.splice(i, 1); if (!l.length) byKey.delete(k); }
    for (const x of back) {
        if (!x.isConnected || !host.contains(x)) continue;
        const k = keyOf(x), l = byKey.get(k);
        if (!l) byKey.set(k, [x]);
        else { if (!l.includes(x)) l.push(x); l.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)); }
    }
    return byKey;
}
function putBack([e, n, top, rows], host, byKey = indexRows(host)) {
    // only the rows of a key looked up are measured, each once a call: measuring every row was slower still (task #27652)
    const seen = new Map();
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

// Task #28162: what sidebar_groups.js notes before a table's redraw: each scroller's place and the shown rows' keys in page order, with their tops near the view only. putBack reads
// the tops of the first row at a scroller's top, the rows beside it and the one it lands on; a long list's other rows (312 goals) are not measured: a row above the view has the top
// -Infinity and one below it Infinity, so they keep their order and none is taken for the row being read. The first row at the highest scroller's top is found by halves; the
// one clipped above it, the rows down to the window's bottom and a few under it (the rows beside the one read, the next when it left) are measured.
const DRAWN = 'tr[data-key],.ir-row[data-row-key]';
const BELOW = 4;
function nearRows(host, from) {
    const all = [...host.querySelectorAll(DRAWN)].filter(r => !r.closest('[hidden]')), seen = new Map();
    const box = i => { const r = all[i]; let b = seen.get(r); if (b === undefined) seen.set(r, b = r.getClientRects().length ? r.getBoundingClientRect() : null); return b; };
    const topAt = i => { for (; i < all.length; i++) { const b = box(i); if (b) return b.top; } return Infinity; }, view = innerHeight;
    let lo = 0, hi = all.length, under = 0;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (topAt(mid) < from - 0.5) lo = mid + 1; else hi = mid; }
    const out = [];
    let i = lo - 1, last = -Infinity;
    while (i > 0 && !box(i)) i--; // the shown row just above: a clipped first row is read too
    i = Math.max(0, i);
    for (let k = 0; k < i; k++) out.push([keyOf(all[k]), -Infinity]);
    for (; i < all.length; i++) {
        const b = box(i);
        if (!b) continue;
        if (b.top < last - 0.5) return null; // rows not in page order: measure them all
        last = b.top; out.push([keyOf(all[i]), b.top, all[i].classList.contains('nl-row') ? b.bottom : undefined]); // Needs you can insert delayed posts between the clipped first row and the next one (#27393)
        if (b.top > view && ++under >= BELOW) { i++; break; }
    }
    for (; i < all.length; i++) out.push([keyOf(all[i]), Infinity]);
    return out;
}
const allRows = host => [...host.querySelectorAll(DRAWN)].filter(r => r.getClientRects().length).map(r => { const b = r.getBoundingClientRect(); return [keyOf(r), b.top, r.classList.contains('nl-row') ? b.bottom : undefined]; });
export function capture(host) {
    const out = [];
    for (let e = host; e; e = e.parentElement) if (e.scrollTop > 0 || (e === host && host.dataset.pointerRests)) out.push([e, e.scrollTop, e.getBoundingClientRect().top]); // at the top too while a mouse rests on the list: a new row above does not slide another one under it (task #27056)
    const page = document.scrollingElement;
    if (page?.scrollTop > 0 && !out.some(([e]) => e === page)) out.push([page, page.scrollTop, 0]);
    if (!out.length) return out; // at the top: no row is held, none is measured
    const rows = nearRows(host, Math.min(...out.map(x => x[2]))) || allRows(host);
    return out.map(x => [...x, rows]);
}

export function follow(host, scrolls) {
    stopLast?.();
    // a mouse resting on the list (inbox_sidebar.js marks it): the row under it is the one held, so a row that arrives or moves above it cannot slide another under it (task #27056)
    const k = host.dataset.pointerRests && host.dataset.pointerKey;
    if (k) scrolls = scrolls.map(([e, n, top, rows, sel]) => { const at = rows.findIndex(([x]) => x === k); return [e, n, top, at > 0 ? [...rows.slice(at), ...rows.slice(0, at).reverse()] : rows, sel]; }); // when it leaves, the next row, then the nearest above, as in placeOf (task #27214)
    for (const [e] of scrolls) set.delete(e); // the place a last follower left is not this one's: the redraw itself may move the scroller
    let index = null;
    const group = host.dataset.group, again = records => { if (host.dataset.group !== group || foreign()) { stop(); return; } index = index && records ? updateIndex(index, records, host) || indexRows(host) : indexRows(host); for (const p of scrolls) putBack(p, host, index); };
    const mo = new MutationObserver(again), t = setTimeout(() => stop(), 3000); // interval-ok: one bounded wait for the rows a table mounts after its draw, not a poll
    function stop() { mo.disconnect(); clearTimeout(t); for (const k of STOP_ON) host.removeEventListener(k, stop); for (const w of where) w.removeEventListener('scroll', moved); if (stopLast === stop) stopLast = null; }
    mo.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', ...KEY_ATTRS] });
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
