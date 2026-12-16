import { loadStyles } from './lazy_styles.js';
loadStyles('copy_reveal.css');
// A tap shows the buttons of the reply and the code block it lands on, and hides the ones shown before (task #26894: on a touch screen they are hidden at rest, as with a mouse).
function only(target, sel, cls) {
    const el = target.closest && target.closest(sel);
    for (const old of document.querySelectorAll(`.${cls}`)) {
        if (old !== el) old.classList.remove(cls);
    }
    if (el && !el.classList.contains(cls)) el.classList.add(cls);
}
export function reveal(target) {
    only(target, ".chat-bubble.assistant", "copy-revealed");
    only(target, ".code-block", "code-revealed");
}
