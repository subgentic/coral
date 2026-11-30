/* The Goals State menu: every state with its count, in one menu inside the View panel (task #22678, mock v4: the bar has no State button; UI/UX #22527 MUST-6). */
import { importOnce } from './import_once.js';
const { el } = await importOnce('./dom_el.js');
const { moreMenu } = await importOnce('./more_menu.js');
export function mountGoalStateMenu(node, pills, readCounts) {
    node.querySelector('.gl-state-field')?.remove();
    node.querySelectorAll('.team-tb-pills,.team-tb-select,.inbox-pill-field').forEach(e => e.remove());
    const panel = node.querySelector('.list-bar-menu'); if (!panel || !pills) return;
    const menu = moreMenu('goals-state-menu', pills.items.map(it => ({ label: `${it.label}${it.count === undefined ? '' : ` ${it.count}`}`, pressed: it.key === pills.current, run: () => pills.onPick(it.key) })), { label: 'Goal state', wrapClass: 'task-more gl-state-menu' });
    menu.querySelectorAll('[role=menuitemcheckbox]').forEach((item, i) => { item.replaceChildren(el('span', null, pills.items[i].label), document.createTextNode(' '), el('span', 'gl-state-count', pills.items[i].count === undefined ? '…' : String(pills.items[i].count))); });
    const b = menu.querySelector('button'); const word = pills.items.find(it => it.key === pills.current)?.label || 'All'; b.textContent = `${word} ▾`; b.setAttribute('aria-label', `State: ${word}`);
    if (readCounts) b.addEventListener('click', async () => { try { const counts = await readCounts(); if (menu.isConnected) menu.querySelectorAll('.gl-state-count').forEach((n, i) => { n.textContent = String(counts[pills.items[i].key]); }); } catch { /* Keep unknown counts explicit; choices remain usable. */ } });
    const field = el('div', 'list-bar-field gl-state-field'); field.append(el('span', 'list-bar-field-label', 'State'), menu);
    const view = panel.querySelector(':scope > .goals-view-field'); if (view) view.after(field); else panel.prepend(field); // View first, then State, then the old Filters fields (the Orchestrator's ruling)
}
