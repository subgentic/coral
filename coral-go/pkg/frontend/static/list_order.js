/* Moved out of render.js as it was (#3795): no behaviour change. */
import { redrawLiveList, liveListEl } from './list_hooks.js';
import { state } from './state.js';
import { getListComparator } from './agent_filter.js';
import { sessionTeamKey } from './server_base.js';

/** The board whose chat the panel currently shows (or null). */
   // older messages not loaded yet
// The board the message state above belongs to, and whether its latest page has loaded. The state
// outlives the panel, so switching between agents of one board doesn't load the page again (#3722).
   // the panel generation whose load is in flight (0: none)
  // a load was asked for while one was in flight (after a send)
// Loads what's new on the board into the panel. Once the latest page is in, the board is asked
// only for the messages after the newest one shown (after_id), so a steady poll costs one small
// request that returns nothing (#3722). The latest page is loaded again when the total says
// messages were deleted, or a page or more arrived at once.
// Board chat @mention autocomplete
// ── Session ordering ──────────────────────────────────────────────────
function _getSessionOrder() {
    try {
        return JSON.parse(state.settings.session_order || "[]");
    } catch { return []; }
}

export function _sortByOrder(sessions) {
    const cmp = getListComparator(); // a sort chosen on the list bar orders the rows; with none, the order they were dragged to
    if (cmp) return [...sessions].sort(cmp);
    const order = _getSessionOrder();
    if (!order.length) return sessions;
    const posMap = {};
    order.forEach((sid, i) => { posMap[sid] = i; });
    return [...sessions].sort((a, b) => {
        const pa = posMap[a.session_id] ?? 9999;
        const pb = posMap[b.session_id] ?? 9999;
        return pa - pb;
    });
}

// Restart and resume replace an agent with a new session id. The server moves the old id's place to the new one in the saved order
// (#4943), but this page read the order once at startup: when a session the page has not seen appears, the saved order is read
// again, so the replaced agent stays where it was in its group. A drag being saved is never overwritten by that read. (Its place
// among the groups comes from the list's order: see _mergeFeedDiff in websocket.js.)
let _knownIds = null;
let _savingOrder = 0;
let _readingOrder = false;

export function followServerOrder(sessions) {
    const ids = new Set((sessions || []).map(s => s.session_id));
    const before = _knownIds;
    _knownIds = ids;
    if (!before) return; // the first list: the order was read with the settings
    for (const id of ids) {
        if (!before.has(id)) { _readServerOrder(); return; }
    }
}

async function _readServerOrder() {
    if (_readingOrder || _savingOrder) return;
    _readingOrder = true;
    try {
        const resp = await fetch("/api/settings");
        if (!resp.ok) return;
        const saved = ((await resp.json()).settings || {}).session_order;
        if (_savingOrder || saved === undefined || saved === state.settings.session_order) return;
        state.settings.session_order = saved;
        redrawLiveList();
    } catch (e) {
        console.error("Failed to read session order:", e);
    } finally {
        _readingOrder = false;
    }
}

export async function _saveSessionOrder(orderedIds) {
    state.settings.session_order = JSON.stringify(orderedIds);
    _savingOrder++;
    try {
        await fetch("/api/settings", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ session_order: state.settings.session_order }),
        });
    } catch (e) {
        console.error("Failed to save session order:", e);
    } finally {
        _savingOrder--;
    }
}

// ── Pinned agents (task #23895) ───────────────────────────────────────
// An agent pinned in the team view stays right under its team's orchestrator, above the On a task / No task groups, in the order it was pinned. The pins are the pinned_agents setting
// (a JSON list of { team, id }, the team's key and the agent's session id), saved on the server so they hold in every browser, the Mac app and the phone; a restart moves a pin to the agent's new id
// (the server does it, as for the saved order above). The row menu's Pin / Unpin and the team's draw (status_groups.js) read them here.
function _pins() {
    try { const v = JSON.parse(state.settings.pinned_agents || "[]"); return Array.isArray(v) ? v.filter(e => e && typeof e.team === "string" && typeof e.id === "string") : []; } catch { return []; }
}
/** The session ids pinned in a team, in the order they were pinned. */
export const pinnedIds = team => _pins().filter(e => e.team === team).map(e => e.id);
/** Whether this agent is pinned in its team. */
export const isPinned = s => !!s.session_id && _pins().some(e => e.team === sessionTeamKey(s) && e.id === s.session_id);
/** Pin the agent (at the end of its team's pins), or unpin it; saved at once. */
export async function togglePin(s) {
    const team = sessionTeamKey(s), id = s.session_id;
    if (!team || !id) return;
    const pins = _pins(), on = pins.some(e => e.team === team && e.id === id);
    const next = on ? pins.filter(e => !(e.team === team && e.id === id)) : [...pins, { team, id }].slice(-200);
    state.settings.pinned_agents = JSON.stringify(next);
    redrawLiveList();
    try {
        await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned_agents: state.settings.pinned_agents }) });
    } catch (e) { console.error("Failed to save the pinned agents:", e); }
}

// ── Group ordering ───────────────────────────────────────────────────

export function _getGroupOrder() {
    try {
        return JSON.parse(state.settings.group_order || "[]");
    } catch { return []; }
}

// The rows a person has not dragged keep the place they were first drawn in (#10386, Beta: a folder row jumped from under the pointer when an agent in it started, because the list's own order puts the folder of the
// newest session first). A new group goes after the ones already seen; the saved order, when there is one, still decides first.
const _firstSeen = new Map();
export function _sortGroups(groupEntries) {
    for (const [name] of groupEntries) if (!_firstSeen.has(name)) _firstSeen.set(name, _firstSeen.size);
    const order = _getGroupOrder();
    const posMap = {};
    order.forEach((name, i) => { posMap[name] = i; });
    return [...groupEntries].sort((a, b) => {
        const pa = posMap[a[0]] ?? 9999;
        const pb = posMap[b[0]] ?? 9999;
        return pa !== pb ? pa - pb : _firstSeen.get(a[0]) - _firstSeen.get(b[0]);
    });
}

async function _saveGroupOrder(orderedNames) {
    state.settings.group_order = JSON.stringify(orderedNames);
    try {
        await fetch("/api/settings", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ group_order: state.settings.group_order }),
        });
    } catch (e) {
        console.error("Failed to save group order:", e);
    }
}

function _getCurrentGroupNames() {
    // Get current group names from the rendered sidebar
    const headers = document.querySelectorAll('.session-group-header[data-group-name]');
    return Array.from(headers).map(el => el.dataset.groupName);
}

export async function moveGroupUp(groupName) {
    const names = _getCurrentGroupNames();
    const idx = names.indexOf(groupName);
    if (idx <= 0) return;
    [names[idx - 1], names[idx]] = [names[idx], names[idx - 1]];
    await _saveGroupOrder(names);
    redrawLiveList();
}

export async function moveGroupDown(groupName) {
    const names = _getCurrentGroupNames();
    const idx = names.indexOf(groupName);
    if (idx < 0 || idx >= names.length - 1) return;
    [names[idx], names[idx + 1]] = [names[idx + 1], names[idx]];
    await _saveGroupOrder(names);
    redrawLiveList();
}

// ── Session reorder (Move Up/Down) ───────────────────────────────────

export function moveSessionUp(sessionId) {
    _moveSession(sessionId, -1);
}

export function moveSessionDown(sessionId) {
    _moveSession(sessionId, 1);
}

function _moveSession(sessionId, direction) {
    const list = liveListEl();
    if (!list) return;
    const items = [...list.querySelectorAll(".session-group-item")];
    const ids = items.map(el => el.dataset.sessionId);
    const idx = ids.indexOf(sessionId);
    if (idx < 0) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= ids.length) return;
    [ids[idx], ids[targetIdx]] = [ids[targetIdx], ids[idx]];
    _saveSessionOrder(ids);
    redrawLiveList();
}
