/* Text size (#23921): the picker in Settings > Appearance (task #24170: the menu has no row of its own). The size itself is theme_init.js's (window.__coralTextSize): it is applied before first paint and kept in this browser or app. */
import { loadStyles } from './lazy_styles.js';
import { isPhoneLayout } from './phone_layout.js';
import { applySettingsFont } from './xterm_renderer.js';
await loadStyles('text_size.css');

const size = () => window.__coralTextSize;
window.addEventListener('coral:text-size', () => applySettingsFont()); // an open terminal is drawn again at the new size

export { drawPicker } from './text_size_picker.js'; // the Settings picker (task #26252)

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
