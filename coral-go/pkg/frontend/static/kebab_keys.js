/* The sidebar kebab menu's keys (#15445), loaded the first time a menu opens so none of it is in the start graph: Up, Down, Home and End move between the items, and Tab closes the menu and goes on from its button. */
import { menuMove } from './menu_keys.js';
import { closeSidebarKebabs } from './sidebar_menus.js';
import { importOnce, loadedModule } from './import_once.js';

const pinMenu = await importOnce('./pins.js').catch(console.error); // Pin / Unpin goes into an agent row's menu as it opens (task #23895)
await importOnce('./team_order.js').catch(console.error); // boundary disabled states on Move Up / Move Down (task #26577)
await importOnce('./menu_help.js').catch(console.error); // size the first menu with its help sheet before it becomes a pointer target (#19188)

document.addEventListener('keydown', e => {
    // Escape closes an open menu wherever the focus is, and the key stops there (task #27813): a menu opened with a click leaves the focus on its button, outside the
    // menu, and the page's Escape (kbd_areas.js goBack) then sent it to the top bar's Agents tab. The focus goes back to the button unless it was somewhere else.
    if (e.key === 'Escape' && !e.defaultPrevented) {
        const open = [...document.querySelectorAll('.sidebar-kebab-menu')].find(m => m.style.display !== 'none');
        if (open) {
            const btn = open.previousElementSibling, a = document.activeElement, back = !a || a === document.body || a === btn || open.contains(a);
            e.preventDefault(); e.stopPropagation();
            closeSidebarKebabs();
            if (back && btn?.isConnected) btn.focus({ preventScroll: true });
            return;
        }
    }
    const menu = e.target.closest?.('.sidebar-kebab-menu');
    if (!menu) return;
    if (e.key === 'Tab') { closeSidebarKebabs({ restoreFocus: true }); return; }
    const items = [...menu.querySelectorAll('.overflow-menu-item')].filter(i => !i.disabled && i.getClientRects().length > 0); // the items that are shown and enabled: a team menu's More group is hidden until opened, and boundary Move Up/Down may be disabled
    const to = menuMove(e.key, items.length, items.indexOf(document.activeElement));
    if (to >= 0) { e.preventDefault(); items[to].focus(); }
}, true);

/** Position the opening only after its help has its final size. Cancelled openings never reach here. */
export function placeSidebarMenu(btn, menu, event) {
    pinMenu?.addPin(btn, menu);
    loadedModule('./team_order.js')?.syncMoveButtons(menu);
    // Measured hidden; the tablet drawer (#15258) transforms and clips, so its box is the window
    for (const it of menu.querySelectorAll('.overflow-menu-item')) if (!it.hasAttribute('role')) it.setAttribute('role', 'menuitem');
    window.menuHelp?.(menu); // menu_help.js (fetched by kebab_keys.js) sets it: lines drawn before the menu is measured (#17492)
    const r = btn.getBoundingClientRect(), sb = menu.closest('.tablet-open');
    const x = sb ? sb.getBoundingClientRect() : new DOMRect(0, 0, innerWidth, innerHeight);
    // A menu longer than the screen scrolls inside it and never runs past its edge: a phone's row menu is 16 items (#17333), and Stop at the foot must be reachable.
    // On a phone the bottom tab bar is on screen under the menu: the menu ends above it, so its last items are not drawn over the bar's taps (task #26646).
    const nav = document.querySelector('.phone-nav'), floor = nav && nav.getClientRects().length ? Math.min(innerHeight, nav.getBoundingClientRect().top) : innerHeight;
    menu.style.maxHeight = Math.max(120, Math.min(x.height, floor) - 16) + 'px'; menu.style.overflowY = 'auto';
    const h = menu.offsetHeight, w = menu.offsetWidth;
    const want = r.bottom + h > Math.min(x.bottom, floor) ? r.top - h : r.bottom + 2;
    menu.style.top = Math.max(8, Math.min(want - x.top, Math.min(x.height, floor) - h - 8)) + 'px';
    menu.style.left = Math.min(r.left - x.left, x.width - w - 8) + 'px';
    menu.style.visibility = '';
    // Opened from the keyboard (Enter or Space is a click with no pointer): the focus goes to the first item.
    if (event?.detail === 0) menu.querySelector('.overflow-menu-item')?.focus({ preventScroll: true });
}
