/* A row's ⋯ menu stops above a phone's fixed bottom tab bar (task #22472): an item under the bar cannot be tapped, so a menu that would reach it opens above its button. Call it once the menu is shown. */
export function aboveTabBar(menu) {
    const bar = document.querySelector('.mobile-tab-bar')?.getBoundingClientRect().top;
    if (bar && menu.getBoundingClientRect().bottom > bar - 8) { menu.style.top = 'auto'; menu.style.bottom = 'calc(100% + 4px)'; }
}
