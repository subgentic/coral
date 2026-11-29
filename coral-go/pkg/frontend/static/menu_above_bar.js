/* A row menu stays above visible phone navigation. Lifted menus use viewport coordinates;
 * legacy absolute menus use their containing block. Called after placement. */
export function aboveTabBar(menu, toggle) {
    const bars = [...document.querySelectorAll('.phone-nav, .mobile-tab-bar')].map(n => n.getBoundingClientRect()).filter(r => r.height > 0);
    if (!bars.length) return;
    const bottom = Math.min(...bars.map(r => r.top));
    if (menu.getBoundingClientRect().bottom <= bottom - 8) return;
    if (menu.style.position === 'fixed') {
        menu.style.maxHeight = `${Math.max(0, bottom - 16)}px`;
        const height = menu.getBoundingClientRect().height;
        menu.style.top = `${Math.max(8, Math.min(toggle.getBoundingClientRect().top - height - 4, bottom - height - 8))}px`;
        menu.style.bottom = 'auto';
    } else { menu.style.top = 'auto'; menu.style.bottom = 'calc(100% + 4px)'; }
}
