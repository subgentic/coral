/* A button that opens a menu of actions (#7407): the team dialog's More and each member's actions. The button has aria-haspopup="menu", aria-expanded and aria-controls (the menu's id);
 * the menu is role="menu" with role="menuitem" buttons. It opens on a click or ArrowDown with its first item focused; ArrowUp and ArrowDown, Home and End move; Escape closes it and gives the focus back
 * to the button (and is not the dialog's Escape); Tab, a click elsewhere or a choice closes it. It opens below the button, or above it when there is not room below inside the dialog's body: a menu
 * is never cut off by the footer. Only one is open at a time. */
import { onViewShown } from './view_switch.js';
import { menuMove } from './menu_keys.js';
import { keepMenuOnScreen } from './menu_fit.js';
import { importOnce } from './import_once.js';
const { aboveTabBar } = await importOnce('./menu_above_bar.js');

let current = null; // { toggle, menu }

const items = menu => [...menu.querySelectorAll('[role="menuitem"]:not([disabled]):not([hidden]),[role="menuitemcheckbox"]:not([disabled]):not([hidden])')].filter(e => { const style = getComputedStyle(e); return style.display !== 'none' && style.visibility !== 'hidden'; });

export function closeMenus({ restoreFocus = false, leaveFocus = false } = {}) {
    if (!current) return;
    const { toggle, menu, restore, observer, stopTrackingFocus } = current;
    const focusInMenu = menu.contains(document.activeElement);
    current = null;
    observer?.disconnect();
    stopTrackingFocus?.();
    restore?.();
    menu.hidden = true;
    menu.classList.remove('team-menu-up');
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus();
    // Any other close (a scroll, a resize, another view, a choice) while the focus was in the menu: the hidden menu would drop it to <body>, and the next Escape would close what is behind
    // (the preview pane, task #26880). It goes back to the button, as Escape does; Tab moves on from the menu itself (leaveFocus).
    else if (focusInMenu && !leaveFocus && toggle.isConnected && toggle.getClientRects().length && !menu.contains(toggle)) toggle.focus({ preventScroll: true });
}

/** Table menus stay in the DOM for their row's selectors, but paint in the top layer, outside every clipping ancestor. */
function liftTableMenu(toggle, menu) {
    const style = menu.getAttribute('style'), popover = menu.getAttribute('popover');
    let marker = null;
    Object.assign(menu.style, { position: 'fixed', visibility: 'visible', inset: 'auto', margin: '0', translate: '', left: '0px', top: '0px', width: 'max-content', minWidth: '0', maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100dvh - 16px)', overflowY: 'auto' });
    if (typeof menu.showPopover === 'function') {
        menu.setAttribute('popover', 'manual');
        menu.showPopover();
    } else {
        marker = document.createComment('row menu'); menu.before(marker); document.body.append(menu);
    }
    const place = () => {
        const t = toggle.getBoundingClientRect(), r = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(8, Math.min(t.right - r.width, innerWidth - r.width - 8))}px`;
        menu.style.top = `${Math.max(8, Math.min(t.bottom + r.height + 4 <= innerHeight - 8 ? t.bottom + 4 : t.top - r.height - 4, innerHeight - r.height - 8))}px`;
        aboveTabBar(menu, toggle);
    };
    // Each frame: text zoom or a late font resizes the open menu, or the list moves under it with no scroll (a row drawn above, task #23619): it is placed again.
    let was = '', frame = 0;
    // Dots a redraw took away close it (task #23663); hidden dots measure zero: it stays put, not pinned in the corner.
    const follow = () => { if (!toggle.isConnected) return current?.toggle === toggle && closeMenus(); const t = toggle.getBoundingClientRect(), r = menu.getBoundingClientRect(), now = [t.left, t.top, t.bottom, r.width, r.height, innerWidth, innerHeight].join(); if (now !== was && toggle.getClientRects().length) { was = now; place(); } frame = requestAnimationFrame(follow); };
    follow();
    return () => {
        cancelAnimationFrame(frame);
        if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) menu.hidePopover();
        if (marker) marker.replaceWith(menu);
        if (popover === null) menu.removeAttribute('popover'); else menu.setAttribute('popover', popover);
        if (style === null) menu.removeAttribute('style'); else menu.setAttribute('style', style);
    };
}

function place(toggle, menu) {
    menu.classList.remove('team-menu-up');
    const box = toggle.closest('.settings-modal-body, .modal-content') || document.body;
    const room = box.getBoundingClientRect().bottom - toggle.getBoundingClientRect().bottom;
    if (menu.getBoundingClientRect().height > room - 8) menu.classList.add('team-menu-up');
    keepMenuOnScreen(menu, toggle);
}

// A refresh may replace a row and all its action closures. Reopen only on the
// same row in the same folder, using the newly rendered menu and current data.
let reopen = null; // a redraw's reopen of a row-list menu: where the keyboard was (the same action or the toggle; nothing when it was elsewhere), applied when the new toggle's menu opens
function restoreRowMenu(previous, anchor, irAnchor) {
    if (current !== previous) return;
    const active = document.activeElement;
    const restoreFocus = active === document.body || !active?.isConnected || previous.menu.contains(active) || active === previous.toggle;
    const scope = anchor?.scope;
    const row = scope?.isConnected && scope.dataset.group === anchor.group
        ? [...scope.querySelectorAll('tr[data-key]')].find(r => r.dataset.key === anchor.key) : null;
    const toggle = row && [...row.querySelectorAll('[aria-haspopup="menu"][aria-controls]')].find(t =>
        t.className === anchor.toggleClass && t.getAttribute('aria-label') === anchor.label);
    const focus = previous.focus;
    closeMenus();
    if (irAnchor && !toggle) { const again = [...document.querySelectorAll('.ir-row')].find(r => r.dataset.rowKey === irAnchor.key && r.getClientRects().length && irAnchor.kinds.every(c => r.closest('.ir-list')?.classList.contains(c)))?.querySelector(`[data-ir-ctl="${irAnchor.ctl}"]`); if (again && !again.getAttribute('aria-controls') && !again.dataset.irOpening) { reopen = { el: again, focus, restoreFocus, until: Date.now() + 5000 }; again.click(); } return; } // the list's own redraw (swapRows) has already pressed it when it kept the list: once is enough
    if (!toggle || toggle.disabled || !toggle.getClientRects().length) return;
    const menu = document.getElementById(toggle.getAttribute('aria-controls'));
    if (!menu || !items(menu).length) return;
    openMenu(toggle, { focusFirst: false });
    if (restoreFocus) {
        const action = focus?.action && items(menu).find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === focus.action);
        // A vanished action must not turn the next Enter into a different command.
        (action || toggle).focus({ preventScroll: true });
    }
}

export function openMenu(toggle, { focusFirst = true } = {}) {
    const menu = document.getElementById(toggle.getAttribute('aria-controls') || '');
    if (!menu || !toggle.isConnected) return;
    const again = reopen && reopen.el === toggle && Date.now() < reopen.until ? reopen : null; reopen = null; if (again) focusFirst = false;
    closeMenus();
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    current = { toggle, menu, scrolled: scrollPositions(toggle) }; openWidth = innerWidth;
    const previous = current;
    const trackFocus = () => {
        const active = document.activeElement;
        previous.focus = active === toggle ? { toggle: true } : { action: items(menu).includes(active) ? (active.getAttribute('aria-label') || active.textContent.trim()) : null };
    };
    menu.addEventListener('focusin', trackFocus); toggle.addEventListener('focusin', trackFocus);
    current.stopTrackingFocus = () => { menu.removeEventListener('focusin', trackFocus); toggle.removeEventListener('focusin', trackFocus); };
    trackFocus();
    if (menu.matches('.dt-mail-menu') || toggle.closest('.dt-box, .ir-list') || toggle.hasAttribute('data-menu-layer')) {
        current.restore = liftTableMenu(toggle, menu);
        const row = toggle.closest('tr[data-key]'), scope = toggle.closest('#group-table-view');
        const anchor = row && scope ? { scope, group: scope.dataset.group, key: row.dataset.key, toggleClass: toggle.className, label: toggle.getAttribute('aria-label') } : null;
        const irRow = toggle.closest('.ir-row[data-row-key]'), irAnchor = irRow ? { key: irRow.dataset.rowKey, ctl: toggle.dataset.irCtl, kinds: [...(irRow.closest('.ir-list')?.classList || [])].filter(c => !c.startsWith('ir-')) } : null; // a row list's row has no tr[data-key]: when a redraw replaces the whole list (not its rows), the menu opens again on the row that is there now (task #23526)
        current.observer = new MutationObserver(() => { if (!toggle.isConnected || !menu.isConnected) restoreRowMenu(previous, anchor, irAnchor); });
        current.observer.observe(document.body, { childList: true, subtree: true });
    } else place(toggle, menu);
    if (focusFirst) items(menu)[0]?.focus({ preventScroll: true }); // the placed menu is already on screen: taking focus must not scroll the dialog (that scroll would close the menu, #12909)
    if (again?.restoreFocus) { const action = again.focus?.action && items(menu).find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === again.focus.action); (action || toggle).focus({ preventScroll: true }); } // a vanished action must not turn the next Enter into a different command
    current.userScrolled = false;
    current.scrolled = scrollPositions(toggle); // the baseline for 'moved since open' is taken after the open's own focus and placement: only a LATER scroll closes it
}

/** The menu button's click: open it, or close it when it is open. */
export function toggleMenu(toggle) {
    if (current && current.toggle === toggle) closeMenus({ restoreFocus: true });
    else openMenu(toggle);
}

document.addEventListener('keydown', e => {
    if (!current) return;
    const { toggle, menu } = current;
    const on = document.activeElement;
    if (!(menu.contains(on) || on === toggle)) return;
    const list = items(menu);
    const i = list.indexOf(on);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenus({ restoreFocus: true }); return; }
    if (e.key === 'Tab') { closeMenus({ leaveFocus: true }); return; }
    const to = menuMove(e.key, list.length, on === toggle ? -1 : i);
    if (to < 0) return;
    e.preventDefault();
    list[to]?.focus();
    current.scrolled = scrollPositions(toggle); // moving the keyboard to an item can scroll the box the menu sits in (a short window: a phone on its side at 200% text); that scroll is the menu's own, and its event, a frame later, must not close it (goal_head_phone: 'Escape gives the focus back to More')
}, true); // capture: before the page's Escape closes the dialog behind the menu

document.addEventListener('click', e => {
    if (!current) return;
    const { toggle, menu } = current;
    if (toggle.contains(e.target)) return; // the button's own handler toggles
    if (menu.contains(e.target) && e.target.closest('[role="menuitem"]')) closeMenus(); // a choice closes it (the item's action runs on this same click)
    else if (!menu.contains(e.target)) closeMenus();
});

// ArrowDown on the closed button opens it.
document.addEventListener('keydown', e => {
    if (current || e.key !== 'ArrowDown') return;
    const t = e.target.closest && e.target.closest('[aria-haspopup="menu"][aria-controls]');
    if (t && t.closest('#launch-step-team')) { e.preventDefault(); openMenu(t); }
});

// An open table menu belongs to its current row and position, never to the next page or a scrolled-away row.
onViewShown(() => closeMenus());
let openWidth = 0;
window.addEventListener('resize', () => { if (current && openWidth && innerWidth === openWidth) return; closeMenus(); }); // a phone's address bar showing or hiding (or the keyboard) changes only the height: the menu stays, a rotation or a window resize (the width) closes it (#17712)
// Where every scrolled ancestor of the toggle (and the page) is, when the menu opens: a scroll event is dispatched a frame after the scroll, so one for a scroll that ended before the menu opened (a click that
// follows a scrollIntoView, a poll's redraw) arrives with the menu open and nothing moved since. Only a container that moved since the open closes the menu (#12880).
function scrollPositions(toggle) {
    const at = new Map(), root = document.scrollingElement;
    if (root) at.set(root, root.scrollTop);
    for (let e = toggle.parentElement; e; e = e.parentElement) if (e.scrollHeight > e.clientHeight || e.scrollTop) at.set(e, e.scrollTop);
    return at;
}
document.addEventListener('scroll', e => {
    if (!current || current.menu.contains(e.target)) return;
    const el = e.target === document ? document.scrollingElement : e.target;
    if (!el) return;
    if (el !== document.scrollingElement && !el.contains(current.toggle)) return; // a list that does not hold the toggle (the board's messages jumping to a search match) does not move the menu's row (#12905)
    if (current.scrolled.get(el) === el.scrollTop) return; // it did not move since the menu opened: the event is for an earlier scroll
    // Only the person's scroll closes it (task #26880): a scroll the page starts itself (a redraw putting the list back, keep_place, a fresh open going to the top) leaves the menu
    // open, with the focus in it (it went to <body>, and the next Escape closed the preview pane). A lifted menu follows its button meanwhile.
    if (!current.userScrolled) return;
    closeMenus();
}, true);
// The person scrolling: a wheel or a touch, a press (a scrollbar), or a key the menu did not take (Page Down), since the menu opened. A press on the menu itself is a choice, not a scroll.
for (const type of ['wheel', 'touchmove', 'pointerdown']) document.addEventListener(type, e => { if (current && !current.menu.contains(e.target)) current.userScrolled = true; }, { capture: true, passive: true });
window.addEventListener('keydown', e => { if (current && !e.defaultPrevented) current.userScrolled = true; });
