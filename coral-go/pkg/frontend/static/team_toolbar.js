/* The one toolbar of every list tab of the team page (#7717, the operator: "a consistent UI across our team tabs, a search bar and filters all in a single line"). Goals, Messages, Tasks, Agents, Artifacts and
 * Knowledge each have ONE line: the search field (it grows), then the tab's state pills (and, where the tab has them, the Filters icon and More icon of the list bar), then the tab's primary action at the right
 * (New goal, New task, Distill knowledge), the buttons the height of the field. When the pills do not fit the line they become one compact select on the same line (a container query, team_page.css), and a phone
 * wraps the line at most once. A tab with a list bar (Tasks, Messages, Artifacts: list_bar.js) puts its pills and action INTO the bar's own row (`adopt`); a tab without one (Goals, Agents, Knowledge) gets a row
 * with a search field of the same make (`build`), so no tab draws its own. Text is set with textContent only.
 *
 *   build({ label, placeholder, value, onSearch, pills, action })  -> the row element (a search field, the pills, the action)
 *   adopt(row, { pills, chips, action })                           -> puts the pills, the chips of the filters that are on and the action into a list bar's `.list-bar-search-row`
 *   pills: { label, items: [{ key, label, count }], more?: [{ key, label, count }], current, onPick(key) }                                       */
import { markHidden } from './visible_marks.js';
import { revealSideways } from './reveal_sideways.js';
import { importOnce } from './import_once.js';
const { filterMenu } = await importOnce('./filter_menu.js');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; };

/** The pills of a tab as one group of buttons, and the same choice as a compact select (shown instead of the group when the line is narrow). */
function pillElements(p) {
    // more than six pills (Tasks has seven, each with its count; Goals' six fit) need more room before they stand in for the select (team_page.css, #9861)
    const group = el('div', `goals-chips goals-chips-row team-tb-pills${p.items.length > 6 ? ' team-tb-pills-many' : ''}${p.multi ? ' team-tb-pills-multi' : ''}`); group.setAttribute('role', 'group'); group.setAttribute('aria-label', p.label);
    // p.multi (#16087): several pills may be on at once; `current` is the list of keys that are, [] stands for the pill 'all', which clears the rest; the compact form is a check box each, not a select
    const multi = !!p.multi, on = key => multi ? (key === 'all' ? !p.current.length : p.current.includes(key)) : p.current === key;
    const select = multi ? el('div', 'team-tb-select team-tb-checks') : el('select', 'field list-bar-select team-tb-select'); select.setAttribute('aria-label', p.label); if (multi) select.setAttribute('role', 'group');
    for (const it of p.items) {
        const text = it.count == null ? it.label : `${it.label} ${it.count}`; // a pill whose count is not known yet (Goals' Done: read when picked, #14641) says no number
        const b = el('button', 'goals-chip', text); b.type = 'button'; b.dataset.filter = it.key; b.setAttribute('aria-pressed', String(on(it.key)));
        if (!it.count && it.key !== 'all') b.classList.add('goals-chip-zero');
        b.addEventListener('click', () => p.onPick(it.key));
        group.append(b);
        if (multi) {
            const box = el('input'); box.type = 'checkbox'; box.checked = on(it.key); box.addEventListener('change', () => p.onPick(it.key));
            const lab = el('label', 'team-tb-check'); lab.append(box, el('span', null, text)); select.append(lab);
        } else { const o = el('option', null, text); o.value = it.key; o.selected = p.current === it.key; select.append(o); }
    }
    // more (#15830): the states the strip does not show, as one select after the pills (and the same options at the end of the compact select); it says the state when one of them is the view
    if (p.more && p.more.length) {
        const m = el('select', 'field list-bar-select team-tb-more'); m.setAttribute('aria-label', `${p.label}: other states`);
        const none = el('option', null, 'More'); none.value = ''; m.append(none);
        for (const it of p.more) {
            const text = `${it.label} ${it.count}`;
            const o = el('option', null, text); o.value = it.key; o.selected = p.current === it.key; m.append(o);
            const c = el('option', null, text); c.value = it.key; c.selected = p.current === it.key; select.append(c);
        }
        m.dataset.on = String(p.more.some(it => it.key === p.current));
        m.addEventListener('change', () => { if (m.value) p.onPick(m.value); });
        group.append(m);
    }
    // selectOnly: states the strip leaves out to fit the mock's pills; the compact select (a narrow line, a phone) still lists them
    if (!multi) for (const it of p.selectOnly || []) { const o = el('option', null, `${it.label} ${it.count}`); o.value = it.key; o.selected = p.current === it.key; select.append(o); }
    if (!multi) select.addEventListener('change', () => p.onPick(select.value));
    return [group, select];
}

/** The pills of a tab as the one filter control of every list page (task #24554: the Needs you "Kind: All" button, filter_menu.js): "State: Active", a menu of the choices with their counts.
 * The strip and its compact select stay only where a page draws its own control from them (Needs you's Kind, Activity's Important: `keepStrip`). */
function filterElement(p) {
    const name = p.name || (/ that are$/.test(p.label || '') ? 'State' : 'Show');
    const menu = filterMenu(p.id || '', { name, label: p.label, items: p.items, more: [...(p.more || []), ...(p.selectOnly || [])], current: p.current, multi: !!p.multi, onPick: p.onPick, wrapClass: 'team-tb-filter' });
    menu.querySelector('button').dataset.filter = 'menu'; // the toolbar keeps the focus on it across a redraw, as it did on a pill
    return menu;
}

/** A filter that is on, as a removable chip ("No goal ×"): pressing it takes the filter off. */
function chipButton(c) {
    const label = markHidden(c.label, { strict: true }), aria = markHidden(c.aria || `Remove the ${c.label} filter`, { strict: true });
    const b = el('button', 'goals-chip team-tb-chip', `${label} \u00d7`); b.type = 'button'; b.setAttribute('aria-label', aria); b.title = aria; b.setAttribute('aria-pressed', 'true');
    b.addEventListener('click', c.onRemove);
    return b;
}

/** Put the pills and the action into a list bar's search row: [search][pills or select][Filters][More][action]. Called on every draw: what an earlier draw put there goes first. */
export function adopt(row, { pills = null, chips = [], action = null } = {}) {
    // Live refreshes supply fresh closures for the same choices. Keep the mounted
    // controls (and an open picker), but route their events to the latest handler.
    const key = JSON.stringify([pills, chips]);
    const previous = row._adopted;
    if (previous && previous.key === key && previous.action === action &&
        previous.nodes.every(n => row.contains(n))) {
        previous.pills = pills;
        previous.chips = chips;
        return row;
    }
    const next = { key, action, pills, chips };
    if (pills) pills = { ...pills, onPick: key => next.pills.onPick(key) };
    chips = chips.map((chip, i) => ({ ...chip, onRemove: e => next.chips[i].onRemove(e) }));
    for (const old of row.querySelectorAll('.team-tb-pills, .team-tb-select, .team-tb-filter, .team-tb-chip, .team-tb-chips, .team-tb-action')) old.remove();
    row.classList.add('team-toolbar-row');
    const first = row.querySelector('.list-bar-chips-inrow') || row.querySelector('.list-bar-toggle') || row.querySelector('.list-bar-more');
    if (pills && pills.keepStrip) { const [group, select] = pillElements(pills); for (const e of [group, select]) { if (first) row.insertBefore(e, first); else row.append(e); } const on = group.querySelector('[aria-pressed="true"]'), at = on ? on.textContent : ''; if (row._revealed !== at) { row._revealed = at; revealSideways(on); } } // only when the strip first appears or the pressed pill changes: a redraw with the same pill must not scroll anything (task #26708)
    else if (pills) { const menu = filterElement(pills); if (first) row.insertBefore(menu, first); else row.append(menu); }
    // every filter that is on, one removable chip each (#7782), in the row itself after the pills (ellipsis when they do not fit), so the toolbar never changes height
    row.classList.toggle('team-toolbar-chips', chips.length > 0);
    if (chips.length) { const box = el('div', 'team-tb-chips'); for (const chip of chips) box.append(chipButton(chip)); // the row shows the first (css); "+N" stands for the rest, which the Filters panel lists
        if (chips.length > 1) { const more = el('button', 'goals-chip team-tb-chip team-tb-chip-more', `+${chips.length - 1}`); more.type = 'button'; const moreName = `${chips.length - 1} more filters are on: open the filters`; more.title = moreName; more.setAttribute('aria-label', moreName); more.addEventListener('click', () => row.querySelector('.list-bar-toggle, .list-bar-filter-btn')?.click()); box.append(more); }
        row.insertBefore(box, row.querySelector('.list-bar-toggle, .list-bar-more, .team-tb-action')); } // in the row, after the pills, never on a line of its own (#9078)
    if (action) { action.classList.add('team-tb-action'); row.append(action); }
    // Inbox moves the compact select into its filter panel after adoption.
    next.nodes = [...row.querySelectorAll('.team-tb-pills, .team-tb-filter, .team-tb-chips, .team-tb-action')];
    row._adopted = next;
    return row;
}

/** A row of its own for a tab with no list bar: a search field in the list bar's make (so it looks and measures the same), then the pills, then the action. */
export function build({ id = '', label, placeholder, value = '', onSearch = null, pills = null, action = null }) {
    const row = el('div', 'toolbar list-bar-search-row team-toolbar-row');
    const wrap = el('div', 'list-bar-search-wrap');
    const q = el('input', 'field field-clear list-bar-search'); q.type = 'search'; q.placeholder = placeholder; q.maxLength = 200; q.autocomplete = 'off'; q.spellcheck = false; q.value = value; if (id) q.id = id;
    q.setAttribute('aria-label', label);
    wrap.append(q);
    row.append(wrap);
    if (onSearch) q.addEventListener('input', () => { onSearch(q.value); const again = id && document.getElementById(id); if (again && again !== q) { again.focus({ preventScroll: true }); try { again.setSelectionRange(again.value.length, again.value.length); } catch { /* a search field has a caret */ } } }); // the tab is drawn again for the new text: the caret goes on in the new field
    if (pills && pills.keepStrip) { const [group, select] = pillElements(pills); row.append(group, select); }
    else if (pills) row.append(filterElement(pills));
    if (action) { action.classList.add('team-tb-action'); row.append(action); }
    return row;
}

/** The selection bar's place on the line (#7743): `node` goes in a span right after the search field and the row is marked `team-toolbar-selecting`, which hides the pills, the select, the chip, the Filters and More icons and the
 *  action (css) while something is selected, so the bar replaces the line instead of adding one. `mountSelection(row, null)` takes it away and the line is as it was. `adopt` leaves the span alone across redraws. The search field stays. */
export function mountSelection(row, node) {
    if (!row) return;
    if (row._selObserver) { row._selObserver.disconnect(); row._selObserver = null; } // one observer per row, never one per mount (#15656)
    for (const old of row.querySelectorAll(':scope > .team-tb-selection')) old.remove();
    row.classList.toggle('team-toolbar-selecting', !!node);
    row.classList.toggle('tb-low', !!node && !!row.closest('.inbox-folder-toolbar')); // an Inbox folder keeps its title, search and filters and puts the actions on a line of their own under them (#15540)
    if (!node) return;
    const slot = el('span', 'team-tb-selection'); slot.append(node);
    const wrap = row.querySelector(':scope > .list-bar-search-wrap');
    if (wrap) wrap.after(slot); else row.prepend(slot);
    const bar = row.classList.contains('tb-low') && row.parentElement;
    if (bar) (row._selObserver = new ResizeObserver(() => bar.style.setProperty('--sel-up', Math.round(slot.getBoundingClientRect().top - bar.getBoundingClientRect().top) + 'px'))).observe(bar); // a phone keeps only this line stuck at the top while the list scrolls (#15632)
}
