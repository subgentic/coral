/* Overlays given back together, and page writes held while an entry is given back (task #25903). Loaded with Settings' history and the artifact viewer, not at start.
 * A page switch made while an overlay's entry is being given back (Settings' Inbox link, the viewer's "Open the computer") waits for that Back: written at once, the Back would land
 * behind it and undo it. Applied on the last such Back's popstate, as overlay_history.js counts it (before the router reads the address), or after 1 s if the Back never comes. */
import { ours, stack, popOverlay } from './overlay_history.js';

const writes = [];
let timer = 0, n = ours.n;
const flush = () => { clearTimeout(timer); for (const [fn, a] of writes.splice(0)) fn.apply(history, a); };
// Applied the moment the count of our own Backs falls to 0, in overlay_history.js's popstate listener: before the router's reads the address. A listener of this file's own would run too late,
// since window's popstate listeners run in the order they were added, capture or not, and this file is added after both (task #26000: the phone's sheet and viewer closed together undid Computers).
Object.defineProperty(ours, 'n', { get: () => n, set: v => { const was = n; n = v; if (!v && was) flush(); } });
for (const k of ['pushState', 'replaceState']) {
    const fn = history[k];
    history[k] = function (...a) { if (ours.n > 0) { writes.push([fn, a]); clearTimeout(timer); timer = setTimeout(() => { ours.n = 0; }, 1000); return; } return fn.apply(this, a); };
}

/** Several overlays closed together by themselves (Settings closed with its sections' entries): their entries go in one step when they are the top ones, else each is forgotten. */
export function popOverlays(ids) {
    const top = stack.slice(-ids.length);
    if (ids.length && top.length === ids.length && top.every(o => ids.includes(o.id))) {
        stack.length -= ids.length;
        if (history.state?.coralOverlay - ours.n === stack.length + ids.length) { ours.n++; history.go(-ids.length); }
    } else for (const id of ids) popOverlay(id);
}
