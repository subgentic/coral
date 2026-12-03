/* Text size (#23921): the picker in Settings > Appearance and the A− / A+ row of the menu. The size itself is theme_init.js's (window.__coralTextSize): it is applied before first paint and kept in this browser or app. */
import { el } from './dom_el.js';
import { onBuilt } from './lazy_dom.js';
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

/** The menu's row: smaller, the size now, larger. The menu stays open while it is used. */
export function fillMenuRow(row) {
    const button = (words, name, by) => {
        const b = el('button', `btn menu-item text-size-step ${row.closest('#top-bar-settings-menu') ? 'overflow-menu-item' : 'nav-more-item'}`); b.type = 'button'; b.append(el('span', '', words)); // a menu item's label is its last child element (the menus' code and tests read it so)
        b.setAttribute('role', 'menuitem'); b.setAttribute('aria-label', name); b.dataset.keepOpen = '';
        b.addEventListener('click', e => { e.stopPropagation(); size().step(by); }); // the menu stays open: its own close-on-click never hears this one
        return b;
    };
    const smaller = button('A−', 'Smaller text', -1), larger = button('A+', 'Larger text', 1);
    const now = el('span', 'text-size-now'); now.setAttribute('role', 'status');
    const label = el('span', 'text-size-label', 'Text size'); label.setAttribute('aria-hidden', 'true');
    row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Text size');
    row.replaceChildren(label, smaller, now, larger);
    follow(row, () => {
        const n = size().get(), steps = size().steps;
        now.textContent = `${n}%`;
        smaller.setAttribute('aria-disabled', String(n === steps[0])); larger.setAttribute('aria-disabled', String(n === steps[steps.length - 1])); // not `disabled`: the focus stays where the person is pressing
    });
}

// Where the row lives. The gear menu has a place for it in its template; the phone's drawer and the narrow menu are built again each time they
// open, so the row is put in after each build, under Appearance (or under Settings where the menu has no Appearance).
onBuilt('top-bar-settings-menu', menu => { const row = menu.querySelector('#top-bar-text-size'); if (row) fillMenuRow(row); });
const more = document.getElementById('nav-more-menu');
if (more) {
    const place = () => {
        if (more.querySelector('.nav-text-size')) return;
        const at = more.querySelector('[data-on-click="m-appearance"]') || more.querySelector('[data-on-click="m-close-top-bar-settings-then-show-settings-modal"]');
        if (!at) return;
        const row = el('div', 'nav-text-size'); at.after(row); fillMenuRow(row);
    };
    new MutationObserver(place).observe(more, { childList: true });
    place();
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
