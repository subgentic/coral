/* The Text size picker in Settings > General (#23921), on its own so the Settings rows draw it in the same pass as the rest (task #26252): fetched later, it grew its row by
 * about 100 px under the person's eyes and moved every row below it. Its rules are in settings.css, which the rows load before they draw. text_size.js keeps the rest. */
import { el } from './dom_el.js';
import { MENU_KEYS, menuMove } from './menu_keys.js';

const size = () => window.__coralTextSize;

/** Calls `paint` now and after every change, for as long as `node` is in the page. */
function follow(node, paint) {
    const on = () => { if (node.isConnected) paint(); else window.removeEventListener('coral:text-size', on); };
    window.addEventListener('coral:text-size', on);
    paint();
}

/** The Settings row: the steps as one radio group, what it does, and a line to read it by. */
export function drawPicker(slot) {
    if (!size()) return; // theme_init.js sets the size before first paint; a page without it (a test fixture) draws no picker rather than stopping the rows
    const group = el('div', 'text-size-seg'); group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', 'Text size');
    const buttons = size().steps.map(n => {
        const b = el('button', 'btn text-size-btn', `${n}%`); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.value = String(n);
        b.addEventListener('click', () => size().set(n));
        return b;
    });
    group.append(...buttons);
    group.addEventListener('keydown', e => { // one tab stop; the arrows move the choice and take it, as a radio group does
        const key = { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' }[e.key] || e.key, at = buttons.indexOf(document.activeElement);
        if (!MENU_KEYS.has(key) || at < 0) return;
        e.preventDefault();
        const next = buttons[menuMove(key, buttons.length, at)];
        next.focus(); next.click();
    });
    const help = el('p', 'sv-help', 'Makes all text in Coral bigger or smaller. Saved on this device.');
    const preview = el('p', 'text-size-preview'); preview.append(el('strong', '', 'Preview.'), ' The draft is ready. Should the guide cover Windows too?');
    slot.replaceChildren(group, help, preview);
    follow(group, () => { for (const b of buttons) { const on = Number(b.dataset.value) === size().get(); b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; } });
}
