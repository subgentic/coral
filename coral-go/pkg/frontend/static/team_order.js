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
    const rows = [...root.querySelectorAll('.desktop-team-row')];
    if (rows.length) {
        const keyOf = r => r.dataset.team || r.querySelector('.desktop-team-toggle')?.dataset.team || '';
        const target = targetKey && rows.find(r => keyOf(r) === targetKey);
        const group = target?.dataset.teamGroup;
        const scoped = group ? rows.filter(r => r.dataset.teamGroup === group) : rows;
        const keys = scoped.map(keyOf).filter(Boolean);
        if (keys.length) return keys;
    }
    const folder = pick('[data-list="teams"] > .ir-row[data-team]', e => e.dataset.team);
    if (folder.length) return folder;
    const teamCards = pick('li.session-team-group > .session-group-header[data-group-name]', e => e.dataset.groupName);
    if (targetKey && teamCards.includes(targetKey)) return teamCards;
    return pick('.session-group-header[data-group-name]', e => e.dataset.groupName);
}

function shownKeysInGroup(root = liveListEl(), group = '') {
    if (!root) return [];
    if (!group) return shownKeys(root);
    return [...root.querySelectorAll('.desktop-team-row')]
        .filter(r => r.dataset.teamGroup === group)
        .map(r => r.dataset.team || r.querySelector('.desktop-team-toggle')?.dataset.team || '')
        .filter(Boolean);
}

function focusTeamControl(key, target = 'menu', source = 'sidebar') {
    if (target === 'none') return;
    const find = () => {
        if (source === 'inbox') {
            const row = [...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]')].find(r => r.dataset.team === key);
            return row ? { row, btn: row.querySelector('.ir-more') } : null;
        }
        const root = liveListEl();
        if (!root) return null;
        const row = [...root.querySelectorAll('.desktop-team-row')].find(r => (r.dataset.team || r.querySelector('.desktop-team-toggle')?.dataset.team) === key);
        if (row) {
            const sel = target === 'toggle' ? '.desktop-team-toggle'
                : target === 'grip' ? '.desktop-team-grip'
                : target === 'page' ? '.desktop-team-open-page'
                : target === 'fold' ? '.desktop-team-fold'
                : '.desktop-team-tools .sidebar-kebab-btn';
            return { btn: row.querySelector(sel) || row.querySelector('.desktop-team-toggle') };
        }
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
    if (typeof requestAnimationFrame === 'function' && typeof document !== 'undefined' && document.addEventListener) {
        let moved = false;
        const onFocus = e => { if (e.target !== btn) moved = true; };
        document.addEventListener('focusin', onFocus, true);
        requestAnimationFrame(() => {
            document.removeEventListener('focusin', onFocus, true);
            if (!moved && (!btn || document.activeElement !== btn)) apply();
        });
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

/** Move a team to index `toIdx` among `shown`, persist `group_order`, restore focus, and announce its new position. */
export async function moveTeamTo(key, toIdx, { shown, group = '', source = 'sidebar', focusTarget = 'menu', label } = {}) {
    const keys = cleanKeys(shown || (group ? shownKeysInGroup(liveListEl(), group) : shownKeys(liveListEl(), key)));
    const at = keys.indexOf(key);
    if (at < 0 || toIdx < 0 || toIdx >= keys.length || toIdx === at) return false;
    const next = keys.slice();
    next.splice(at, 1);
    next.splice(toIdx, 0, key);
    const began = { table: null }; // mark as user's own action so Inbox table hover-hold does not defer the redraw
    document.dispatchEvent(new CustomEvent('coral:action-start', { detail: began }));
    const ok = await saveOrder(mergeOrder(_getGroupOrder(), next));
    redrawLiveList();
    document.dispatchEvent(new CustomEvent('coral:team-order'));
    document.dispatchEvent(new CustomEvent('coral:action-result', { detail: began }));
    if (ok) {
        focusTeamControl(key, focusTarget, source);
        announceMove(label || keyLabel(key), toIdx + 1, keys.length);
    }
    return ok;
}

/** Move a team by `delta` (-1 or 1) among `shown`, persist `group_order`, keep focus and announce its new position. */
export async function moveTeam(key, delta, opts = {}) {
    const keys = cleanKeys(opts.shown || (opts.group ? shownKeysInGroup(liveListEl(), opts.group) : shownKeys(liveListEl(), key)));
    const at = keys.indexOf(key), to = at + delta;
    if (at < 0 || to < 0 || to >= keys.length) return false;
    return moveTeamTo(key, to, { ...opts, shown: keys });
}

/* PointerEvents drag-and-drop for desktop Teams rows (task #28181, mock #26577 Option A).
 * Listeners stay on window and look up live rows by data-team / data-team-group so a live-update redraw mid-drag never loses the gesture. */
let drag = null;
const DRAG_THRESHOLD_PX = 4;

const groupRows = d => [...d.list.querySelectorAll('.desktop-team-row')].filter(r => r.dataset.teamGroup === d.group);

function clearDragClasses(list) {
    if (!list) return;
    delete list.dataset.teamDragging;
    for (const r of list.querySelectorAll('.team-dragging, .team-drop-before, .team-drop-after')) {
        r.classList.remove('team-dragging', 'team-drop-before', 'team-drop-after');
    }
}

function computeDrop(d, clientY) {
    const rows = groupRows(d);
    if (rows.length < 2) return { overKey: null, place: null, toIdx: -1 };
    const keys = rows.map(r => r.dataset.team);
    const at = keys.indexOf(d.key);
    if (at < 0) return { overKey: null, place: null, toIdx: -1 };
    let hit = null, bestDist = Infinity;
    for (const r of rows) {
        const rect = r.getBoundingClientRect();
        const dist = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
        if (dist < bestDist) { bestDist = dist; hit = r; if (dist === 0) break; }
    }
    if (!hit || hit.dataset.team === d.key) return { overKey: null, place: null, toIdx: -1 };
    const line = hit.querySelector('.desktop-team-line')?.getBoundingClientRect() || hit.getBoundingClientRect();
    const mid = (line.top + line.bottom) / 2;
    const place = clientY < mid ? 'before' : 'after';
    const others = keys.filter(k => k !== d.key);
    const j = others.indexOf(hit.dataset.team);
    const toIdx = place === 'before' ? j : j + 1;
    if (toIdx === at) return { overKey: null, place: null, toIdx: -1 };
    return { overKey: hit.dataset.team, place, toIdx };
}

/** Re-apply active drag classes after desktop_teams.js morphs or redraws the list mid-drag. */
export function reapplyDrag() {
    if (!drag || !drag.active) return;
    const list = drag.list.isConnected ? drag.list : liveListEl();
    if (!list) { finishDrag(false); return; }
    drag.list = list;
    clearDragClasses(list);
    list.dataset.teamDragging = '1';
    const rows = groupRows(drag);
    const carried = rows.find(r => r.dataset.team === drag.key);
    if (!carried) { finishDrag(false); return; }
    carried.classList.add('team-dragging');
    if (drag.overKey && drag.place) {
        const over = rows.find(r => r.dataset.team === drag.overKey);
        if (over) over.classList.add(drag.place === 'before' ? 'team-drop-before' : 'team-drop-after');
    }
}

function updateDrag(clientX, clientY) {
    if (!drag) return;
    if (!drag.active) {
        if (Math.hypot(clientX - drag.startX, clientY - drag.startY) < DRAG_THRESHOLD_PX) return;
        drag.active = true;
    }
    const { overKey, place, toIdx } = computeDrop(drag, clientY);
    drag.overKey = overKey;
    drag.place = place;
    drag.toIdx = toIdx;
    reapplyDrag();
}

function onDragMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    updateDrag(e.clientX, e.clientY);
}

function onDragUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (drag.active) updateDrag(e.clientX, e.clientY);
    finishDrag(true);
}

function onDragCancel(e) {
    if (!drag || (e.pointerId !== undefined && e.pointerId !== drag.pointerId)) return;
    finishDrag(false);
}

function onDragKey(e) {
    if (!drag) return;
    if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finishDrag(false);
    }
}

function onWindowBlur() {
    if (drag) finishDrag(false);
}

function finishDrag(commit) {
    const d = drag;
    if (!d) return;
    drag = null;
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragUp);
    window.removeEventListener('pointercancel', onDragCancel);
    window.removeEventListener('keydown', onDragKey, true);
    window.removeEventListener('blur', onWindowBlur);
    const list = d.list.isConnected ? d.list : liveListEl();
    clearDragClasses(list);
    if (commit && d.active && d.toIdx >= 0) {
        if (document.activeElement?.hasAttribute?.('data-team-grip')) document.activeElement.blur();
        const keys = shownKeysInGroup(list, d.group);
        if (keys.indexOf(d.key) !== d.toIdx) {
            moveTeamTo(d.key, d.toIdx, { shown: keys, group: d.group, focusTarget: 'none', label: d.label });
            return;
        }
    }
    if (d.active) redrawLiveList();
}

/** Begin tracking a pointer drag from a desktop team row's grip button. */
export function startTeamDrag(e, latestPos = null) {
    if (!e || e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return false;
    const grip = e.target?.closest?.('[data-team-grip]');
    const row = grip?.closest?.('.desktop-team-row');
    const list = row?.closest?.('#live-sessions-list');
    if (!grip || !row || !list) return false;
    if (drag) finishDrag(false);
    const key = row.dataset.team || grip.dataset.team || '';
    const group = row.dataset.teamGroup || '';
    const label = row.querySelector('.desktop-team-toggle strong')?.textContent?.trim() || '';
    if (!key) return false;
    try { grip.setPointerCapture?.(e.pointerId); } catch {}
    drag = { list, key, group, label, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false, overKey: null, place: null, toIdx: -1 };
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragUp);
    window.addEventListener('pointercancel', onDragCancel);
    window.addEventListener('keydown', onDragKey, true);
    window.addEventListener('blur', onWindowBlur);
    if (latestPos) updateDrag(latestPos.clientX, latestPos.clientY);
    return true;
}
