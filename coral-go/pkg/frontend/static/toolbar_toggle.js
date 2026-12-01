/* The toolbar's two-state button: one click, native keyboard activation, and a stable accessible name. */
import { loadStyles } from './lazy_styles.js';
await loadStyles('activity_kind_menu.css');
export function toolbarToggle(label, on, change, cls = '') {
    const b = document.createElement('button'); b.type = 'button'; b.className = `btn btn-small toolbar-toggle ${cls}`; b.textContent = label;
    b.setAttribute('aria-pressed', String(!!on)); b.classList.toggle('is-active', !!on);
    b.addEventListener('click', () => { const next = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(next)); b.classList.toggle('is-active', next); change(next); });
    return b;
}
