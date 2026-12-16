/* A terminal view at the bottom stays there (task #26603), loaded when a terminal opens so the start path does not carry it. The one xterm internal it reads, the .xterm-viewport
 * element, comes from xterm_internals.js (#5411). */
import { viewportElement } from './xterm_internals.js';

/** Keeps a view that follows the bottom at the bottom when xterm moves it by a scroll event nobody made: xterm sets the view from the .xterm-viewport element's scroll position, and after the
 *  container was hidden (display: none resets it to 0) or resized that position is stale, so the view jumps to the top of the scrollback and stays there while lines arrive (task #26603). A scroll a
 *  person makes (wheel, touch, a press on the scroll bar, a key) within PERSON_MS is theirs: it decides whether the view follows. Returns a function that stops it. */
const PERSON_MS = 1000;
export function keepBottom(term) {
    const vp = viewportElement(term);
    if (!vp || typeof term.onScroll !== 'function') return () => {};
    let following = true, personAt = -Infinity, held = false; // held: a press on the terminal (the scroll bar's drag) is not over yet
    const b = () => term.buffer.active;
    const person = () => { personAt = performance.now(); };
    const press = () => { held = true; person(); };
    const release = () => { if (held) { held = false; person(); } };
    const byPerson = () => held || performance.now() - personAt < PERSON_MS;
    const onVpScroll = () => {
        const at = b().viewportY >= b().baseY;
        if (byPerson()) following = at;
        else if (following && !at) term.scrollToBottom();
    };
    const events = ['wheel', 'touchstart', 'touchmove', 'keydown'];
    for (const e of events) term.element.addEventListener(e, person, { capture: true, passive: true });
    term.element.addEventListener('pointerdown', press, { capture: true, passive: true });
    for (const e of ['pointerup', 'pointercancel']) window.addEventListener(e, release, { capture: true, passive: true });
    vp.addEventListener('scroll', onVpScroll, { passive: true });
    const stopMomentum = touchMomentum(term.element, vp, person);
    const sub = term.onScroll(y => { if (y >= b().baseY) following = true; else if (byPerson()) following = false; });
    return () => {
        for (const e of events) term.element.removeEventListener(e, person, { capture: true });
        term.element.removeEventListener('pointerdown', press, { capture: true });
        for (const e of ['pointerup', 'pointercancel']) window.removeEventListener(e, release, { capture: true });
        vp.removeEventListener('scroll', onVpScroll);
        stopMomentum();
        sub.dispose();
    };
}

// xterm consumes touch movement itself, so the browser cannot supply native inertia.
// Continue only a gesture that actually scrolled its viewport (never a mouse report).
function touchMomentum(element, viewport, person) {
    let frame = 0, touchState = null;
    const stop = () => { cancelAnimationFrame(frame); frame = 0; };
    const start = event => {
        stop();
        touchState = event.touches.length === 1 ? { y: event.touches[0].clientY, time: event.timeStamp, velocity: 0, top: viewport.scrollTop } : null;
    };
    const move = event => {
        if (!touchState || event.touches.length !== 1) { touchState = null; return; }
        const now = event.timeStamp, y = event.touches[0].clientY, elapsed = now - touchState.time;
        if (elapsed > 0) touchState.velocity = Math.max(-3, Math.min(3, (touchState.y - y) / elapsed));
        touchState.y = y; touchState.time = now;
    };
    const end = event => {
        const g = touchState; touchState = null;
        if (!g || event.timeStamp - g.time > 80 || Math.abs(viewport.scrollTop - g.top) < 2 || Math.abs(g.velocity) < 0.1 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        let velocity = g.velocity, time = performance.now(), position = viewport.scrollTop;
        const tick = now => {
            const elapsed = Math.max(0, Math.min(32, now - time)); time = now;
            const limit = viewport.scrollHeight - viewport.clientHeight;
            position = Math.max(0, Math.min(limit, position + velocity * elapsed));
            person(); viewport.scrollTop = position;
            velocity *= Math.exp(-elapsed / 180);
            if (position > 0 && position < limit && Math.abs(velocity) >= 0.05) frame = requestAnimationFrame(tick);
            else frame = 0;
        };
        frame = requestAnimationFrame(tick);
    };
    const cancel = () => { stop(); touchState = null; };
    const listeners = [['touchstart', start], ['touchmove', move], ['touchend', end], ['touchcancel', cancel], ['wheel', cancel]];
    // A tap or a key anywhere ends the coast, so jump to latest or Send in it is not undone (task #27137); a pointerdown comes before its touchstart. The scroll event of the coast's last
    // frame may still be queued: xterm would read the old place from it after Send moved the view, so that one event is dropped.
    let stale = false;
    const outside = () => { if (frame) { stale = true; requestAnimationFrame(() => requestAnimationFrame(() => { stale = false; })); } cancel(); };
    const drop = event => { if (stale) { stale = false; event.stopImmediatePropagation(); } };
    const anywhere = [['keydown', outside], ['pointerdown', outside]];
    for (const [name, fn] of listeners) element.addEventListener(name, fn, {capture: true, passive: true});
    for (const [name, fn] of anywhere) window.addEventListener(name, fn, {capture: true, passive: true});
    viewport.addEventListener('scroll', drop, {capture: true});
    return () => {
        cancel(); viewport.removeEventListener('scroll', drop, {capture: true});
        for (const [name, fn] of listeners) element.removeEventListener(name, fn, {capture: true});
        for (const [name, fn] of anywhere) window.removeEventListener(name, fn, {capture: true});
    };
}
