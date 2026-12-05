/* The one filter control of every list page (task #24554, the Operator on the style walk: one look, the Needs you one). An outline button that says the filter and its value ("State: Active", the
 * value in bold, so nothing chosen is hidden) and opens a menu of the choices, each with its count and a tick on the one that is on (more_menu.js: arrow keys, Escape, focus back). A multi-pick filter
 * ticks several; picking "All" clears them. Toggles beside it use toolbar_toggle.js, in the same outline make.
 *   filterMenu(id, { name, label, items: [{ key, label, count }], more: [...], current, multi, onPick(key) })  ->  <span class="task-more filter-menu"><button>Name: <b>value</b></button><div role=menu>…</div></span> */
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
const { moreMenu } = await importOnce('./more_menu.js');
await loadStyles('filter_menu.css');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; };
let made = 0;
export function filterMenu(id, { name = 'Show', label = '', items = [], more = [], current, multi = false, onPick, wrapClass = '' }) {
    const on = key => multi ? (key === 'all' ? !(current || []).length : (current || []).includes(key)) : current === key;
    const all = [...items, ...more];
    const choices = all.map((it, i) => ({ label: it.label, count: it.count == null ? undefined : it.count, pressed: on(it.key), separatorBefore: i === items.length && i > 0, run: () => onPick(it.key) }));
    const wrap = moreMenu(id || `filter-menu-${++made}`, choices, { label: label || name, wrapClass: `task-more filter-menu ${wrapClass}`.trim() });
    const picked = all.filter(it => on(it.key)), word = multi && picked.length > 1 ? `${picked.length} chosen` : (picked[0] || all[0] || { label: 'All' }).label;
    wrap.querySelectorAll('[role=menuitemcheckbox]').forEach((b, i) => { if (all[i]) b.dataset.filter = all[i].key; }); // each choice names its key, as the pills did (data-filter)
    const button = wrap.querySelector('button');
    button.classList.add('filter-menu-btn');
    button.replaceChildren(document.createTextNode(`${name}: `), el('b', null, word), Object.assign(el('span', 'material-icons filter-menu-caret', 'expand_more'), { ariaHidden: 'true' }));
    button.setAttribute('aria-label', `${label || name}: ${word}`);
    wrap.dataset.value = multi ? (current || []).join(',') : String(current ?? '');
    return wrap;
}
