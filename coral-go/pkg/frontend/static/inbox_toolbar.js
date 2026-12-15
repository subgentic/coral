import { serverField, syncServerField } from './inbox_servers.js';
/* The toolbar of an Inbox folder's page (#8596, goal #62; UI/UX #8589 section 9): the shared list bar (list_bar.js), the same one the team tabs and the Inbox's Tasks folder use: the search box, the Filters icon
 * right beside it at its right end, the folder's pills after it (team_toolbar.js adopt), the chips of what is on below. A folder declares its fields (a list bar spec) and its model (a pure filters module,
 * like goal_filters.js); this draws them and keeps the focus where it was when the page redraws under a poll.
 *
 *   const tb = folderToolbar({ idp: 'inbox-goals', noun: 'goal', searchLabel: 'Search goals', fields, sorts, model }, filters => { ... });
 *   tb.draw({ filters, pills: { label, items: [{ key, label, count }], current, onPick(key) }, options: { team: { values, labels } }, action: a create button (Automations) })  ->  the toolbar's node
 * The Filters panel stays shut across redraws (the bar is built once); the sidebar (the folder list) is not touched. */
import { importOnce } from './import_once.js';
const { buildListBar } = await importOnce('./list_bar.js');
const Toolbar = await importOnce('./team_toolbar.js');
const { mountFoldAll } = await importOnce('./inbox_fold_all.js');
const FOLDS = new Set(['inbox-needs', 'inbox-activity', 'inbox-goals', 'ia']); // the Inbox views whose lists fold: Needs you (both tabs), Activity, Goals and Files ('ia'); Saved and Chats have none

/** The state pills of a folder, in the row where the width permits, and the same choice as a select in the Filters panel for when it does not (css shows one or the other, #8700). Called on every draw; what an earlier draw put there goes first. */
export function adoptPills(node, pills, action = null) {
    const row = node.querySelector('.list-bar-search-row'), menu = node.querySelector('.list-bar-menu');
    Toolbar.adopt(row, { pills, action });
    const select = row.querySelector('.team-tb-select');
    if (!select && pills?.keepStrip) return; // unchanged strip: its select already lives in the panel
    menu?.querySelector(':scope > .inbox-pill-field')?.remove();
    if (!pills || !select || !menu) return;
    const field = document.createElement('div'); field.className = 'list-bar-field inbox-pill-field';
    const label = document.createElement('span'); label.className = 'list-bar-field-label'; label.textContent = pills.panelLabel || 'Show';
    field.append(label, select);
    menu.prepend(field);
}

/** A folder's toolbar: `spec` is a list bar spec without the shared parts (idp, noun, label, searchLabel, placeholder, fields, sorts, model); `onChange(filters)` is told the new, clean filters. */
export function folderToolbar(spec, onChange) {
    const bar = buildListBar({ hideCount: true, collapsible: true, compactPanel: true, doneButton: true, sheet: true, toggleLabel: true, label: `Search and filter ${spec.noun}s`, placeholder: spec.searchLabel, ...spec, fields: [serverField(spec.idp), ...(spec.fields || [])] }, onChange, {});
    bar.node.classList.add('inbox-folder-toolbar'); importOnce('./team_picker.js').then(m => m.enhanceTeamSelects(bar.node)); // the one team picker (task #26578)
    const row = bar.node.querySelector('.list-bar-search-row');
    row.classList.add('gt-toolbar');
    return {
        bar,
        /** Show `filters` in the bar, fill the select options that follow the data, and put the pills in the row; the focus stays on the control that had it. */
        draw({ filters, counts, pills = null, options = {}, action = null }) {
            bar.set(filters, counts);
            syncServerField(bar);
            for (const [key, o] of Object.entries(options)) bar.setOptions(key, o.values, o.labels || {});
            const active = document.activeElement;
            const held = bar.node.contains(active) ? (active.matches('.team-tb-select') ? 'select' : active.dataset.filter) : null;
            adoptPills(bar.node, pills && (spec.idp === 'inbox-needs' || spec.idp === 'inbox-activity') ? { ...pills, keepStrip: true } : pills, action); // Needs you's Kind and Activity's Important draw their own control from the strip (task #24554)
            if (spec.idp === 'inbox-needs') importOnce('./inbox_kind_menu.js').then(m => m.mount(bar.node, pills)).catch(() => {});
            else if (spec.idp === 'inbox-activity') importOnce('./activity_kind_menu.js').then(m => m.mount(bar.node, pills, bar)).catch(() => {});
            if (FOLDS.has(spec.idp)) mountFoldAll(bar.node); // Collapse all / Expand all after Filters, on every Inbox view whose list folds (task #24045)
            if (held) {
                const next = held === 'select' ? bar.node.querySelector('.team-tb-select') : [...bar.node.querySelectorAll('[data-filter]')].find(e => e.dataset.filter === held);
                next?.focus({ preventScroll: true });
            }
            return bar.node;
        },
    };
}
