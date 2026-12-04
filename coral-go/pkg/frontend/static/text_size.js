/* Text size (#23921): the picker in Settings > Appearance (task #24170: the menu has no row of its own). The size itself is theme_init.js's (window.__coralTextSize): it is applied before first paint and kept in this browser or app. */
import { el } from './dom_el.js';
import { MENU_KEYS, menuMove } from './menu_keys.js';
import { loadStyles } from './lazy_styles.js';
import { isPhoneLayout } from './phone_layout.js';
import { applySettingsFont } from './xterm_renderer.js';
await loadStyles('text_size.css');

const size = () => window.__coralTextSize;
window.addEventListener('coral:text-size', () => applySettingsFont()); // an open terminal is drawn again at the new size

/** Calls `paint` now and after every change, for as long as `node` is in the page. */
function follow(node, paint) {
    const on = () => { if (node.isConnected) paint(); else window.removeEventListener('coral:text-size', on); };
    window.addEventListener('coral:text-size', on);
    paint();
}

/** The Settings row: the steps as one radio group, what it does, and a line to read it by. */
export function drawPicker(slot) {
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

// The sign-in notice on a phone at 150% and 175%: one line that opens on a tap (or Enter / Space), so the notices do not take the screen from the page (the stylesheet draws the one line).
const foldNotice = () => {
    const box = document.getElementById('local-auth-banner'), words = box?.querySelector('.local-auth-banner-text');
    if (!box || !words) return;
    const fold = isPhoneLayout() && size().get() >= 150;
    if (!fold) { box.removeAttribute('data-ts-fold'); box.removeAttribute('data-ts-open'); words.removeAttribute('role'); words.removeAttribute('tabindex'); words.removeAttribute('aria-expanded'); return; }
    box.setAttribute('data-ts-fold', ''); words.setAttribute('role', 'button'); words.tabIndex = 0; words.setAttribute('aria-expanded', String(box.hasAttribute('data-ts-open')));
};
const openNotice = () => { const box = document.getElementById('local-auth-banner'); if (!box?.hasAttribute('data-ts-fold')) return; box.toggleAttribute('data-ts-open'); box.querySelector('.local-auth-banner-text')?.setAttribute('aria-expanded', String(box.hasAttribute('data-ts-open'))); };
document.addEventListener('click', e => { if (e.target.closest?.('.local-auth-banner-text')) openNotice(); });
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.local-auth-banner-text[role="button"]')) { e.preventDefault(); openNotice(); } });
for (const ev of ['coral:text-size', 'resize']) window.addEventListener(ev, foldNotice);
foldNotice();
