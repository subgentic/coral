/* The one "view list" of the mailbox (#7785, goal #20; UI/UX's mock #7773): a column of named views with a count each, one of them current, at the left of a list: Needs you, Tasks, Goals, Saved, and the chat
 * folders (All chats, Teams, By CLI, Tags). Workflows and Jobs reuse it later. Below the phone width the same views are ONE select (44 px) at the top, so the list is never squeezed beside a column.
 * An item is a button (a view is not a link); the current one says aria-current and is marked by a bar and weight, not by colour alone; a view that is not built yet is disabled and says "soon" in words.
 * A colour dot (a tag's colour) is a hex colour only. Text is set with textContent only.
 *
 *   build({ id, label, sections, current, onPick, drawer, tabs })  -> the element (the column and the select; with `tabs` the nav is a tab list (role=tablist, tab, aria-selected, aria-controls the page's panel `<id>-panel`) for the phone's strip, #11281; with `drawer`, the column and, on a phone, a drawer opened by a button that names the current view, in place of the select: the Inbox's, #9545)
 *   sections: [{ title?, items: [{ key, label, sub?, count?, unread?, total?, words?, loading?, alert?, dot?, icon?, soon? }] }]      sub: a quieter second line under the name, left out of the phone's strip      unread: the number is the unread count (its name says "3 unread", its tooltip "N in all" from total)      onPick(key) is not called for a disabled item; a section's title is also the select's group label
 *   fold: 'open' | 'shut' makes the item a group's head: in the column a chevron before it folds and unfolds the group (onFold(foldKey, open)), Right and Left do the same from the keys, and the item says aria-expanded; in the phone's strip a small chevron after its name. level: 1 is a row inside a group, drawn indented (the Queues' resource groups, task #24956)
 *   pinFirst (with tabs): the strip's first tab stays at its left edge while the others scroll under it, and the open tab is brought in just after it
 *   update(root, { sections, current })               -> draws the same element again with new counts or another current view; the keyboard stays on the item it was on */
import { loadStyles } from './lazy_styles.js';
import { importOnce } from './import_once.js';
const { markOf } = await importOnce('./agent_marks.js');
await loadStyles('view_list.css'); // the list's rules are not in the start's stylesheet: they arrive with the first screen that draws one (#10706)
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; };
const HEX = /^#[0-9a-f]{3,8}$/i;

/** Existing folder glyphs and the shared provider mark; decoration never contributes to the button's accessible name. */
function folderIcon(name) {
    if (!name) return null;
    const icon = el('span', 'view-list-icon top-bar-icon'); icon.dataset.icon = name; icon.setAttribute('aria-hidden', 'true');
    if (name.startsWith('cli:')) {
        icon.classList.add('agent-type-mark'); icon.dataset.agentType = name.slice(4); if (markOf(name.slice(4))) icon.setAttribute('data-mark', markOf(name.slice(4))); // OpenCode's and Hermes's letter (#12169)
    } else if (name === 'saved-bookmark') {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', 'M4 2.5h8v11L8 10.5l-4 3z'); svg.append(path); icon.append(svg); // the top bar's Saved bookmark
    } else { icon.classList.add('material-icons'); icon.textContent = name; }
    return icon;
}

function draw(root, { sections, current }) {
    const nav = root.querySelector('.view-list-nav'), select = root.querySelector('.view-list-select'), trigger = root.querySelector('.view-list-trigger');
    if (root._tabs) { nav.setAttribute('role', 'tablist'); nav.setAttribute('aria-orientation', 'horizontal'); }
    const held = nav.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    nav.replaceChildren(); select?.replaceChildren();
    nav.classList.toggle('view-list-has-folds', sections.some(sec => sec.items.some(it => it.fold)));
    for (const sec of sections) {
        if (sec.title) nav.append(el('h2', 'group-head view-list-title', sec.title));
        const group = select ? (sec.title ? document.createElement('optgroup') : select) : null;
        if (group && sec.title) group.label = sec.title;
        for (const it of sec.items) {
            const b = el('button', 'view-list-item list-row vl-tab'); b.dataset.coralHook = 'view-list-item'; /* vl-tab: the phone's tab strip draws the same buttons as tabs (view_list.css) */ b.type = 'button'; b.dataset.key = it.key;
            const lab = el('span', 'view-list-label');
            const icon = folderIcon(it.icon);
            if (icon) { b.classList.add('view-list-with-icon'); lab.append(icon); }
            if (it.dot && HEX.test(it.dot)) { const d = el('i', 'view-list-dot'); d.style.setProperty('--view-list-dot', it.dot); d.setAttribute('aria-hidden', 'true'); lab.append(d); }
            if (it.sub) { const text = el('span', 'view-list-text'); text.append(el('span', 'view-list-name', it.label), el('span', 'view-list-sub', it.sub)); lab.append(text); } // a second line under the name: what the view is (a Queues row's 'Pool · 3 computers', task #24835)
            else lab.append(el('span', 'view-list-name', it.label));
            b.append(lab);
            const total = it.unread && it.count == null && it.total != null ? it.total : null; // a chat folder with nothing unread says how many it holds, as the other folders do (#10319): the unread number, when there is one, is the pill
            b.setAttribute('aria-label', it.soon ? `${it.label}, soon` : it.words ? `${it.label}, ${it.words}` : total != null ? `${it.label}, ${total}` : (it.count != null ? `${it.label}, ${it.count}${it.unread ? ' unread' : ''}` : it.label)); // a number that is the unread count says so
            if (it.tip) b.title = it.tip; // what is behind the row, in one line (#10074)
            if (it.unread && it.total != null) b.title = `${it.total} in all`; // the name and the count are read apart ("Teams, 1"), the count once (it is not in the name's text twice)
            if (it.words) b.title = it.loading && it.tip ? `${it.tip}. ${it.words}` : it.words; // the words alone say a count (#13979); while it loads, the folder's explanation stays with them (#27281)
            if (it.soon) { b.disabled = true; b.classList.add('view-list-soon'); b.append(el('span', 'view-list-count', 'soon')); }
            else if (total != null) b.append(el('span', 'view-list-count', total));
            else if (it.count != null) b.append(el('span', it.alert && (Number(it.count) > 0 || Number.isNaN(Number(it.count))) ? 'view-list-count view-list-alert' : it.unread ? 'view-list-count view-list-new' : 'view-list-count', it.count)); // alert: the one count that is a red pill (Needs you), and only while it is above 0; every other count stays quiet
            if (it.key === current) { b.setAttribute('aria-current', 'true'); b.classList.add('view-list-current', 'list-row-current'); }
            if (it.level) b.classList.add('view-list-child');
            let row = b;
            if (it.fold) { b.dataset.fold = it.fold; b.dataset.foldKey = it.foldKey ?? it.key; if (!root._tabs) { b.setAttribute('aria-expanded', String(it.fold === 'open')); row = el('div', 'view-list-fold-row'); const chev = el('button', 'view-list-fold'); chev.type = 'button'; chev.tabIndex = -1; chev.setAttribute('aria-hidden', 'true'); chev.dataset.foldKey = b.dataset.foldKey; chev.dataset.open = it.fold; row.append(chev, b); } } // the chevron is the pointer's; the keyboard folds with Right and Left on the item itself
            if (root._tabs) { b.setAttribute('role', 'tab'); b.id = `${root.dataset.viewList}-tab-${it.key}`; b.setAttribute('aria-selected', it.key === current ? 'true' : 'false'); b.setAttribute('aria-controls', `${root.dataset.viewList}-panel`); } // the phone's strip is a tab list: the page's content under it is its panel (sidebar_groups.js)
            nav.append(row);
            if (it.key === current && trigger) { // the drawer's button: what is open, and how many
                const chevron = el('span', 'material-icons view-list-trigger-icon', 'expand_more'); chevron.setAttribute('aria-hidden', 'true'); // a chevron after the name (it opens a list), not a hamburger
                const lead = folderIcon(it.icon); if (lead) lead.classList.add('view-list-trigger-lead'); // the open folder's own icon in front: the button is the list's switcher, not a page title (#9999)
                trigger.replaceChildren(...(lead ? [lead] : []), el('span', 'view-list-trigger-name', it.label));
                if (it.count != null) trigger.append(el('span', it.alert && (Number(it.count) > 0 || Number.isNaN(Number(it.count))) ? 'view-list-count view-list-alert' : 'view-list-count', it.count));
                trigger.append(chevron);
                trigger.setAttribute('aria-label', `${it.label}${it.count != null ? `, ${it.count}` : ''}. Open the folders`);
            }
            if (!it.soon && group) {
                const o = el('option', null, it.count != null ? `${it.label} (${it.count})` : it.label); o.value = it.key; o.selected = it.key === current;
                group.append(o);
            }
        }
        if (group && sec.title && group.children.length) select.append(group);
    }
    // One Tab stop for the whole column (about fifteen views and tags): the item the keyboard is on, else the current view; Up, Down, Home and End move between the views (Enter and Space choose, as for any button).
    const items = [...nav.querySelectorAll('.view-list-item')].filter(b => !b.disabled);
    const stop = items.find(b => b.dataset.key === held) || items.find(b => b.getAttribute('aria-current') === 'true') || items[0];
    for (const b of nav.querySelectorAll('.view-list-item')) b.tabIndex = b === stop ? 0 : -1;
    if (held) stop?.focus({ preventScroll: true });
    // The phone's tab strip (#11239): the open tab is brought into view when the view changes and when the strip is first drawn, with the tabs on either side showing it scrolls; a person's own scrolling is left alone by a redraw of the same view
    const open = nav.querySelector('.view-list-item[aria-current="true"]'), key = open ? open.dataset.key : '';
    if (open && root._shownKey !== key) { root._shownKey = key; if (!nav._wired) { nav._wired = true; for (const ev of ['pointerdown', 'touchstart', 'wheel', 'keydown']) nav.addEventListener(ev, () => { nav._touchedKey = nav.querySelector('.view-list-item[aria-current="true"]')?.dataset.key || ''; }, { passive: true }); } /* a person who has touched the strip keeps it where they put it until the open view changes */ nav._touchedKey = ''; const centre = nav._centre = () => { const cur = nav.querySelector('.view-list-item[aria-current="true"]'); if (!cur || cur.dataset.key !== key) return; if (nav._touchedKey === key) return; if (root._pinFirst && nav.clientWidth && nav.scrollWidth > nav.clientWidth) { const first = nav.querySelector('.view-list-item'); nav.scrollLeft = cur === first ? 0 : Math.max(0, cur.offsetLeft - first.offsetLeft - first.offsetWidth - 8); return; } /* pinFirst: the first tab stays at the left edge (sticky) and the open one is brought in just after it, not centred under it (the Queues' All resources, task #24956) */ if (nav.clientWidth && nav.scrollWidth > nav.clientWidth) { const target = Math.max(0, cur.offsetLeft - (nav.clientWidth - cur.offsetWidth) / 2), first = nav.querySelector('.view-list-item'); /* the open tab is centred, but when the first tab (Needs you) and the open one fit together the first keeps its label in view: centring Goals scrolled Needs you to its red count alone (#12401) */ const lo = Math.max(0, cur.offsetLeft + cur.offsetWidth + 8 - nav.clientWidth), hi = first && first !== cur ? Math.max(lo, first.offsetLeft - 8) : Infinity; nav.scrollLeft = lo <= hi && first && first !== cur && cur.offsetLeft + cur.offsetWidth - first.offsetLeft + 16 <= nav.clientWidth ? Math.min(Math.max(target, lo), hi) : target; } }; centre(); requestAnimationFrame(() => { centre(); requestAnimationFrame(centre); }); document.fonts?.ready.then(() => { if (root._shownKey === key) centre(); }); /* the strip's width settles with the page's layout and fonts */ } else if (open && nav._centre && root._shownKey === key) nav._centre(); /* the tabs arrive after the first draw (counts, folders): a redraw of the same open view centres it again unless the person has touched the strip */
}

function wireKeys(nav) {
    nav.addEventListener('keydown', e => {
        const b = e.target instanceof Element && e.target.closest('.view-list-item');
        if (!b || e.altKey || e.ctrlKey || e.metaKey) return;
        if (b.dataset.fold && nav._onFold && !nav.closest('.view-list')?._tabs && ((e.key === 'ArrowRight' && b.dataset.fold === 'shut') || (e.key === 'ArrowLeft' && b.dataset.fold === 'open'))) { e.preventDefault(); nav._onFold(b.dataset.foldKey, e.key === 'ArrowRight'); return; } // a group's head: Right unfolds it, Left folds it, as in a tree
        const items = [...nav.querySelectorAll('.view-list-item')].filter(x => !x.disabled), i = items.indexOf(b);
        const across = !!nav.closest('.view-list')?._tabs, to = e.key === 'ArrowDown' || (across && e.key === 'ArrowRight') ? Math.min(items.length - 1, i + 1) : e.key === 'ArrowUp' || (across && e.key === 'ArrowLeft') ? Math.max(0, i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
        if (to < 0) return;
        e.preventDefault();
        for (const x of items) x.tabIndex = x === items[to] ? 0 : -1;
        items[to].focus();
    });
}

/** The drawer (a phone's, with `drawer`): a button that names the current view opens the column as a panel over the page, 86 percent of the width, a scrim behind it; a view, the scrim and Escape close it, and the focus goes back to the button; Tab stays inside the open panel. */
function wireDrawer(root, nav) {
    const trigger = el('button', 'view-list-trigger'); trigger.dataset.coralHook = 'view-list-trigger'; trigger.type = 'button'; trigger.setAttribute('aria-expanded', 'false');
    const scrim = el('div', 'view-list-scrim'); scrim.setAttribute('aria-hidden', 'true');
    nav.id = `${root.dataset.viewList}-drawer`; trigger.setAttribute('aria-controls', nav.id);
    const open = () => { root.classList.add('view-list-open'); trigger.setAttribute('aria-expanded', 'true'); (nav.querySelector('.view-list-item[tabindex="0"]') || nav.querySelector('.view-list-item'))?.focus(); };
    const close = ({ refocus = true } = {}) => {
        if (!root.classList.contains('view-list-open')) return;
        const inside = nav.contains(document.activeElement);
        root.classList.remove('view-list-open'); trigger.setAttribute('aria-expanded', 'false');
        if (refocus && inside) trigger.focus({ preventScroll: true });
    };
    trigger.addEventListener('click', () => (root.classList.contains('view-list-open') ? close() : open()));
    scrim.addEventListener('click', () => close());
    root.addEventListener('keydown', e => {
        if (!root.classList.contains('view-list-open')) return;
        if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
        if (e.key !== 'Tab') return;
        const stops = [...nav.querySelectorAll('.view-list-item:not(:disabled)')].filter(b => b.tabIndex >= 0); // the open drawer is a modal panel over the page: Tab goes round its own stops and never into the page behind the scrim
        if (!stops.length) return;
        const first = stops[0], last = stops[stops.length - 1], at = document.activeElement;
        if (e.shiftKey && (at === first || !nav.contains(at))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (at === last || !nav.contains(at))) { e.preventDefault(); first.focus(); }
    });
    root.prepend(trigger); root.append(scrim);
    return close;
}

/** The phone's strip scrolls sideways when its tabs do not fit: `data-overflow` is on the nav while there is more to the right, and the stylesheet draws a chevron at the edge then (#11583: the last tab was cut with only a faint fade). */
function wireEdge(nav) {
    // The chevron is a button of its own, beside the strip and never over a tab (#11620, #11656): while the tabs are wider than the list the strip gives 44 px of its width to it (data-edge-room on the list), so a tap on it scrolls and picks nothing, and no tab is under it at any text size. It shows while there is more to the right.
    const root = nav.parentNode;
    const btn = el('button', 'btn btn-quiet btn-icon view-list-edge-tap'); btn.type = 'button'; btn.hidden = true; btn.tabIndex = -1; btn.setAttribute('aria-hidden', 'true'); btn.setAttribute('aria-label', 'Scroll tabs'); // the keys already move the strip: not a second stop
    btn.addEventListener('click', () => nav.scrollBy({ left: Math.max(96, nav.clientWidth * 0.6), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    nav.after(btn);
    const edge = () => {
        const room = nav.scrollWidth > root.clientWidth + 2, more = room && nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 2; // room is measured against the list, not the strip, so giving the strip's end to the button does not flip it
        root.toggleAttribute('data-edge-room', room); nav.toggleAttribute('data-overflow', more); btn.hidden = !more;
    };
    nav._edge = edge; nav.addEventListener('scroll', edge, { passive: true }); const ro = new ResizeObserver(edge); ro.observe(nav); ro.observe(root);
}

export function build({ id, label, sections, current, onPick, onFold, drawer = false, tabs = false, pinFirst = false }) {
    const root = el('div', drawer ? 'view-list view-list-drawer' : 'view-list'); root.dataset.viewList = id; root._tabs = tabs; root._pinFirst = tabs && pinFirst; if (root._pinFirst) root.classList.add('view-list-pin-first');
    const nav = el('nav', 'view-list-nav'); nav.setAttribute('aria-label', label);
    const select = drawer ? null : el('select', 'field view-list-select'); if (select) select.setAttribute('aria-label', label);
    root.append(nav); if (select) root.append(select);
    const hint = el('p', 'sr-only', 'Use the arrow keys to move between the views, Home and End for the first and last.'); hint.id = `view-list-hint-${id}`; // the list is one Tab stop: a screen reader says how it moves (#10420)
    nav.setAttribute('aria-describedby', hint.id); root.append(hint);
    const closeDrawer = drawer ? wireDrawer(root, nav) : () => {};
    nav._onFold = onFold; wireKeys(nav); if (tabs) wireEdge(nav);
    // a picked view hides with the panel: the focus goes back to the button, not to the page's top
    nav.addEventListener('click', e => { const f = e.target instanceof Element && e.target.closest('.view-list-fold'); if (f) { onFold?.(f.dataset.foldKey, f.dataset.open !== 'open'); return; } const b = e.target instanceof Element && e.target.closest('.view-list-item'); if (b && !b.disabled) { closeDrawer(); onPick(b.dataset.key); } });
    select?.addEventListener('change', () => onPick(select.value));
    draw(root, { sections, current }); root._drawn = specKey({ sections, current }); nav._edge?.();
    return root;
}

// The Inbox draws its folders on every read (a goal's update, a count): the same folders and counts are not built again, which replaced every button and set the page's observers off
// for nothing (task #27652: about 10 ms of each busy Goals refresh at 4x)
const specKey = ({ sections, current }) => JSON.stringify([sections, current]);
export function update(root, spec) { const k = specKey(spec); if (root._drawn === k) return; draw(root, spec); root._drawn = k; root.querySelector('.view-list-nav')._edge?.(); }
