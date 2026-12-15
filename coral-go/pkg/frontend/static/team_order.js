/* The order of the teams (task #26577), lazy. One order for every list of teams: the saved `group_order` setting, a list of team keys, first at the top. The classic Agents list, the Teams view and the Inbox Teams
 * folder all read it, and Move up, Move down, drag by the grip and Alt+Up / Alt+Down all write it, so a team sits in the same place in each.
 * A team that is not on the saved list sits after the listed ones, in the order its list had it (the classic list's own rule: a new team does not jump above the ones a person placed).
 * A move saves the whole order, never just the teams on screen: a team that is hidden (asleep, filtered, on another computer) keeps its place on the list. Only the Operator's browser can save it
 * (PUT /api/settings is Operator-only, and the Hub does not carry the write). */
import { state } from './state.js';
import { _getGroupOrder, _sortGroups } from './list_order.js';
import { redrawLiveList, liveListEl } from './list_hooks.js';
import { showToast } from './notifications.js';

/** The items in the saved order, by the classic list's own rule (_sortGroups: a team with no place sits after the placed ones, and keeps the place it was first drawn in, so a team never jumps under the pointer). No saved order: the list's own. */
export function sortTeams(items, keyOf = x => x.key) {
    if (!_getGroupOrder().length) return items;
    return _sortGroups(items.map(x => [keyOf(x), x])).map(e => e[1]);
}

/** The saved order after the teams drawn (`shown`, in their new order) are put in it: the drawn teams that were on the list fill the places they held, the others stay where they were, and a drawn team with no place goes after them. */
export function mergeOrder(saved, shown) {
    const inShown = new Set(shown), had = new Set(saved);
    const placed = shown.filter(k => had.has(k)), fresh = shown.filter(k => !had.has(k));
    let next = 0;
    return [...saved.map(k => inShown.has(k) ? placed[next++] : k), ...fresh];
}

/** The keys of the teams drawn in a list, top to bottom: the classic group headers, the Teams view's rows or the Inbox folder's rows. */
export function shownKeys(root = liveListEl()) {
    if (!root) return [];
    const pick = (sel, get) => [...root.querySelectorAll(sel)].map(get).filter(Boolean);
    const view = pick('.desktop-team-row [data-on-click="desktop-team-open"]', e => e.dataset.team);
    if (view.length) return view;
    const folder = pick('[data-list="teams"] > .ir-row[data-team]', e => e.dataset.team);
    return folder.length ? folder : pick('.session-group-header[data-group-name]', e => e.dataset.groupName);
}

/** Save an order: the page shows it at once; a refusal puts the old one back and says so. */
export async function saveOrder(next) {
    const before = state.settings.group_order;
    state.settings.group_order = JSON.stringify(next);
    try {
        const r = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_order: state.settings.group_order }) });
        if (!r.ok) throw new Error(String(r.status));
        return true;
    } catch {
        state.settings.group_order = before;
        showToast('Could not save the order of the teams.', true);
        return false;
    }
}

/** Put a team at `index` among the teams drawn (`shown`: their keys, top to bottom); true when the order changed. */
export async function moveTeamTo(key, index, shown = shownKeys()) {
    const at = shown.indexOf(key), to = Math.max(0, Math.min(shown.length - 1, index));
    if (at < 0 || at === to) return false;
    const next = shown.slice(); next.splice(at, 1); next.splice(to, 0, key);
    const began = { table: null }; // the person's own result: an open Inbox table draws it at once, not held under the pointer that just let go (sidebar_groups.js)
    document.dispatchEvent(new CustomEvent('coral:action-start', { detail: began }));
    const ok = await saveOrder(mergeOrder(_getGroupOrder(), next));
    redrawLiveList(); document.dispatchEvent(new CustomEvent('coral:team-order'));
    document.dispatchEvent(new CustomEvent('coral:action-result', { detail: began }));
    return ok;
}
/** One place up or down: delta -1 or 1. */
export const moveTeam = (key, delta, shown = shownKeys()) => moveTeamTo(key, shown.indexOf(key) + delta, shown);
