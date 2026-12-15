/* Shared team order (task #26577), lazy. Reads and writes the existing `group_order` setting (a JSON list of team keys, first at the top) across the Teams view (desktop_teams.js), the Inbox Teams folder
 * (teams_list.js) and the classic Agents list (list_order.js / group_cards.js).
 * New or unlisted teams sit after the saved ones in first-seen order so a new team never jumps above placed teams.
 * A move merges the visible list into the full saved order so hidden/asleep/other-computer teams keep their slots.
 * Persistence goes through PUT /api/settings (local computer settings, or the signed-in Hub user's own settings; never /api/remote/<id>).
 * Focus returns to the moved team's menu button and the new position is announced as plain text in a polite live region. */
import { state } from './state.js';
import { _getGroupOrder, _sortGroups } from './list_order.js';
import { redrawLiveList, liveListEl } from './list_hooks.js';
import { showToast } from './notifications.js';
import { keyLabel } from './server_base.js';

let liveRegion = null;
function ensureLiveRegion() {
    if (liveRegion && liveRegion.isConnected) return liveRegion;
    if (typeof document === 'undefined' || !document.body) return null;
    liveRegion = document.querySelector('[data-team-order-live]');
    if (!liveRegion) {
        liveRegion = document.createElement('span');
        liveRegion.className = 'sr-only';
        liveRegion.setAttribute('role', 'status');
        liveRegion.setAttribute('aria-live', 'polite');
        liveRegion.dataset.teamOrderLive = '';
        document.body.append(liveRegion);
    }
    return liveRegion;
}
ensureLiveRegion();

function announceMove(name, pos, total) {
    const el = ensureLiveRegion();
    if (!el) return;
    el.textContent = '';
    const msg = `Moved ${name} to ${pos} of ${total}`;
    setTimeout(() => { el.textContent = msg; }, 0);
}

function cleanKeys(list) {
    const out = [], seen = new Set();
    for (const k of Array.isArray(list) ? list : []) {
        if (typeof k === 'string' && k && !seen.has(k)) { seen.add(k); out.push(k); }
    }
    return out;
}

/** Sort items by the saved `group_order`; unlisted teams follow in first-seen order. */
export function sortTeams(items, keyOf = x => x.key) {
    if (!_getGroupOrder().length) return items;
    return _sortGroups(items.map(x => [keyOf(x), x])).map(e => e[1]);
}

/** Merge a reordered slice (`shown`) back into `saved` so hidden/asleep/other-computer teams keep their slots. */
export function mergeOrder(saved, shown) {
    const cleanSaved = cleanKeys(saved), cleanShown = cleanKeys(shown);
    const inShown = new Set(cleanShown), had = new Set(cleanSaved);
    const placed = cleanShown.filter(k => had.has(k)), fresh = cleanShown.filter(k => !had.has(k));
    let next = 0;
    return [...cleanSaved.map(k => inShown.has(k) ? placed[next++] : k), ...fresh];
}

/** Keys currently drawn in a list, top to bottom. */
export function shownKeys(root = liveListEl(), targetKey = '') {
    if (!root) return [];
    const pick = (sel, get) => [...root.querySelectorAll(sel)].map(get).filter(Boolean);
    const view = pick('.desktop-team-row [data-on-click="desktop-team-open"]', e => e.dataset.team);
    if (view.length) return view;
    const folder = pick('[data-list="teams"] > .ir-row[data-team]', e => e.dataset.team);
    if (folder.length) return folder;
    const teamCards = pick('li.session-team-group > .session-group-header[data-group-name]', e => e.dataset.groupName);
    if (targetKey && teamCards.includes(targetKey)) return teamCards;
    return pick('.session-group-header[data-group-name]', e => e.dataset.groupName);
}

function focusMenuButton(key, source) {
    const find = () => {
        if (source === 'inbox') {
            const row = [...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]')].find(r => r.dataset.team === key);
            return row ? { row, btn: row.querySelector('.ir-more') } : null;
        }
        const root = liveListEl();
        if (!root) return null;
        const viewOpen = [...root.querySelectorAll('.desktop-team-row [data-on-click="desktop-team-open"]')].find(b => b.dataset.team === key);
        if (viewOpen) return { btn: viewOpen.closest('.desktop-team-row')?.querySelector('.desktop-team-tools .sidebar-kebab-btn') };
        const hdr = [...root.querySelectorAll('.session-group-header[data-group-name]')].find(h => h.dataset.groupName === key);
        if (hdr) return { btn: hdr.querySelector('.sidebar-kebab-btn') };
        return null;
    };
    const apply = () => {
        const hit = find();
        if (!hit?.btn) return null;
        if (hit.row) hit.row.classList.add('ir-refocus');
        hit.btn.focus({ preventScroll: true });
        if (hit.row) hit.row.classList.remove('ir-refocus');
        return hit.btn;
    };
    const btn = apply();
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => { if (!btn || document.activeElement !== btn) apply(); });
    }
}

/** Disable Move Up on the first group and Move Down on the last group in an open sidebar menu. */
export function syncMoveButtons(menu) {
    const moves = menu?.querySelectorAll?.('[data-on-click="group-move"]');
    if (!moves?.length) return;
    const group = moves[0].dataset.group;
    if (!group) return;
    const keys = shownKeys(liveListEl(), group), idx = keys.indexOf(group);
    for (const b of moves) {
        const off = idx < 0 || (b.dataset.dir === 'up' ? idx === 0 : idx === keys.length - 1);
        b.disabled = off;
        b.setAttribute('aria-disabled', String(off));
    }
}

/** Save an order through PUT /api/settings; revert and toast on failure. */
export async function saveOrder(next) {
    const clean = cleanKeys(next);
    const before = state.settings.group_order;
    state.settings.group_order = JSON.stringify(clean);
    try {
        const r = await fetch('/api/settings', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ group_order: state.settings.group_order }),
        });
        if (!r.ok) throw new Error(String(r.status));
        return true;
    } catch {
        state.settings.group_order = before;
        showToast('Could not save the order of the teams.', true);
        return false;
    }
}

/** Move a team by `delta` (-1 or 1) among `shown`, persist `group_order`, keep menu focus and announce its new position. */
export async function moveTeam(key, delta, { shown, source = 'sidebar', label } = {}) {
    const keys = cleanKeys(shown || shownKeys(liveListEl(), key));
    const at = keys.indexOf(key), to = at + delta;
    if (at < 0 || to < 0 || to >= keys.length) return false;
    const next = keys.slice();
    next.splice(at, 1);
    next.splice(to, 0, key);
    const began = { table: null }; // mark as user's own action so Inbox table hover-hold does not defer the redraw
    document.dispatchEvent(new CustomEvent('coral:action-start', { detail: began }));
    const ok = await saveOrder(mergeOrder(_getGroupOrder(), next));
    redrawLiveList();
    document.dispatchEvent(new CustomEvent('coral:team-order'));
    document.dispatchEvent(new CustomEvent('coral:action-result', { detail: began }));
    if (ok) {
        focusMenuButton(key, source);
        announceMove(label || keyLabel(key), to + 1, keys.length);
    }
    return ok;
}
