/* Overlays given back together, and page writes held while an entry is given back (task #25903). Loaded with Settings' history and the artifact viewer, not at start.
 * A page switch made while an overlay's entry is being given back (Settings' Inbox link, the viewer's "Open the computer") waits for that Back: written at once, the Back would land
 * behind it and undo it. Applied first thing on the last such Back's popstate (this listener is in the capture phase, so it runs before overlay_history.js and the router read it), or after 1 s if the Back never comes. */
import { ours, stack, popOverlay } from './overlay_history.js';

const writes = [];
let timer = 0;
const flush = () => { clearTimeout(timer); for (const [fn, a] of writes.splice(0)) fn.apply(history, a); };
window.addEventListener('popstate', () => { if (ours.n === 1) flush(); }, true);
for (const k of ['pushState', 'replaceState']) {
    const fn = history[k];
    history[k] = function (...a) { if (ours.n > 0) { writes.push([fn, a]); clearTimeout(timer); timer = setTimeout(() => { ours.n = 0; flush(); }, 1000); return; } return fn.apply(this, a); };
}

/** Several overlays closed together by themselves (Settings closed with its sections' entries): their entries go in one step when they are the top ones, else each is forgotten. */
export function popOverlays(ids) {
    const top = stack.slice(-ids.length);
    if (ids.length && top.length === ids.length && top.every(o => ids.includes(o.id))) {
        stack.length -= ids.length;
        if (history.state?.coralOverlay - ours.n === stack.length + ids.length) { ours.n++; history.go(-ids.length); }
    } else for (const id of ids) popOverlay(id);
}
