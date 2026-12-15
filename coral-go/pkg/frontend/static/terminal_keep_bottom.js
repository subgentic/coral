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
    const sub = term.onScroll(y => { if (y >= b().baseY) following = true; else if (byPerson()) following = false; });
    return () => {
        for (const e of events) term.element.removeEventListener(e, person, { capture: true });
        term.element.removeEventListener('pointerdown', press, { capture: true });
        for (const e of ['pointerup', 'pointercancel']) window.removeEventListener(e, release, { capture: true });
        vp.removeEventListener('scroll', onVpScroll);
        sub.dispose();
    };
}
