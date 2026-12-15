// Needs you keeps its kind choices on one line; the same choices become a menu when space runs out (#19470).
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { setHidden } from './dom_write.js';
const { moreMenu } = await importOnce('./more_menu.js');
await loadStyles('inbox_kind_menu.css');
export function mount(node, pills) {
    const key = pills && JSON.stringify([(pills.menuItems || pills.items).map(it => [it.label, it.count, it.key === pills.current]), !!pills.menuItems]), old = node.querySelector('.inbox-kind-control');
    // With Filters hidden on a phone the fold button belongs after Kind (#26785).
    if (old && old._key === key && (!pills.menuItems || !old.nextElementSibling || old.nextElementSibling.matches('.inbox-fold-all'))) return; // the bar drawn again with the same choices keeps its Kind menu: an open one stays open (a redraw follows a click, task #22815)
    node._kindObserver?.disconnect();
    old?.remove();
    const row = node.querySelector('.list-bar-search-row'), group = row.querySelector('.team-tb-pills');
    if (!group || !pills) return;
    const menu = moreMenu('inbox-kind', (pills.menuItems || pills.items).map(it => ({ label: `${it.label}${it.count == null ? '' : ' '+it.count}`, pressed: it.key === pills.current, run: () => pills.onPick(it.key) })), { label: 'Kind', wrapClass: 'inbox-kind-control task-more' });
    menu._key = key;
    const button = menu.querySelector('button'), word = (pills.menuItems || pills.items).find(it => it.key === pills.current)?.label || 'All';
    button.setAttribute('aria-label', `Kind: ${word}`);
    group.classList.add('inbox-kind-strip');
    if (pills.menuItems) { // Waiting on you (mock v4, task #22678): no chips; "Kind: All" says its value and sits last, at the right
        const b = document.createElement('b'); b.textContent = word; button.replaceChildren('Kind: ', b);
        setHidden(group, true); (row.querySelector('.nl-toolbar-actions') || row).append(menu); return;
    }
    button.textContent = 'Kind';
    const toggle = row.querySelector('.list-bar-toggle');
    row.insertBefore(menu, toggle?.parentElement === row ? toggle : row.querySelector('.nl-toolbar-actions'));
    const fit = () => {
        if (!node.isConnected) { node._kindObserver?.disconnect(); return; }
        // Measure the unwrapped strip against its search row, excluding the title, the two tabs (their own line) and bulk-action rows.
        setHidden(group, false); setHidden(menu, true);
        const others = [...row.children].filter(e => e !== group && e !== menu && !e.matches('.inbox-folder-head,.inbox-needs-tabs,.needs-more,.team-tb-selection') && e.getClientRects().length);
        const needed = group.getBoundingClientRect().width + others.reduce((n, e) => n + (e.matches('.list-bar-search-wrap') ? parseFloat(getComputedStyle(e).minWidth) || 160 : e.getBoundingClientRect().width), 0) + (others.length * (parseFloat(getComputedStyle(row).columnGap) || 0));
        const compact = needed > row.clientWidth || innerWidth < 768;
        setHidden(group, compact); setHidden(menu, !compact);
    };
    node._kindObserver = new ResizeObserver(fit); node._kindObserver.observe(row);
    requestAnimationFrame(fit);
    document.fonts?.ready.then(fit);
}
