import { state } from './state.js';
import { redrawLiveList } from './list_hooks.js';
import { escapeAttr, escapeHtml, showToast } from './utils.js';
import { sessionStateInfo, resolveSessionIdentity } from './session_state.js';
import { sessionTeamKey, sessionServer } from './server_base.js';
import { SVGO } from './svg_open.js';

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
const MAX_PINS = 200;
let _saving = Promise.resolve(); // one change at a time in this window: two quick clicks do not read the same list
/** Pin the agent (at the end of its team's pins), or unpin it; saved at once. The list is read from the server first (task #23981): another browser's pin is kept, not written over. A 201st pin is refused with a sentence. */
export const togglePin = (s, undo = false) => (_saving = _saving.then(() => _toggle(s, undo)));
async function _toggle(s, undo) {
    const team = sessionTeamKey(s), id = s.session_id;
    if (!team || !id) return;
    try {
        const r = await fetch("/api/settings");
        const v = r.ok ? ((await r.json()).settings || {}).pinned_agents : undefined;
        if (typeof v === "string") state.settings.pinned_agents = v;
    } catch { /* offline: the list this window has */ }
    const pins = _pins(), on = pins.some(e => e.team === team && e.id === id);
    if (!on && pins.length >= MAX_PINS) { showToast(`${MAX_PINS} agents are pinned already. Unpin one to pin another.`, true); return; }
    const next = on ? pins.filter(e => !(e.team === team && e.id === id)) : [...pins, { team, id }];
    state.settings.pinned_agents = JSON.stringify(next);
    redrawLiveList();
    // the approved list shows no pin at rest (#27667), so Pin and Unpin say what they did, with Undo, as the chat bell's pause does (task #28048); Undo says nothing more
    if (!undo) showToast(`${s.display_name || s.name} is ${on ? 'unpinned' : 'pinned under the orchestrator'}.`, false, 10000, { action: { label: 'Undo', onClick: () => togglePin(s, true) } });
    try {
        await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned_agents: state.settings.pinned_agents }) });
    } catch (e) { console.error("Failed to save the pinned agents:", e); }
}

/** Pin / Unpin in the row menu, before Move Up, when it opens (kebab_keys.js calls this): a team's agent that is not its orchestrator stays under the orchestrator, whatever its status (an asleep one too).
 *  The menu is drawn by session_rows.js on the start path; the item is added here so the start path does not carry it. */
export function addPin(btn, menu) {
    const s = (state.liveSessions || []).find(x => x.session_id === btn.closest('.session-group-item')?.dataset.sessionId);
    const up = menu.querySelector('[data-on-click="agent-move"][data-dir="up"]');
    if (!s || s.archived || !s.board_project || /orchestrator/i.test(s.display_name || s.board_job_title || '') || !up || menu.querySelector('[data-on-click="agent-pin"]')) return;
    const on = isPinned(s);
    up.insertAdjacentHTML('beforebegin', `<button class="menu-item overflow-menu-item" data-on-click="agent-pin" data-session-id="${escapeAttr(s.session_id)}" data-name="${escapeAttr(s.name)}" data-agent-type="${escapeAttr(s.agent_type)}" data-server="${escapeAttr(sessionServer(s))}" title="${escapeAttr(on ? 'Back to its group' : 'Keep this agent under the orchestrator')}">
                ${SVGO.o0}<path d="M9.5 2.5l4 4-2 .5-2.5 2.5.5 3-1 1-2.5-2.5L3 13.5 2.5 13l3-3.5L3 7l1-1 3 .5L9.5 4z"/></svg>
                ${on ? 'Unpin' : 'Pin to the orchestrator'}
            </button>`);
}

/** A team's pinned agents as short rows right under its row in the Teams lists (task #27639, the Operator: 'Pinning an agent to the orchestrator should have them show at the team level too'):
 *  the sidebar's Teams view while the team is folded, and the phone's Teams page. One click or tap opens the agent; unpinning takes the row away. An open team draws its pins under the orchestrator already. */
export function pinnedUnder(team, agents, teamName, phone) {
    const pins = pinnedIds(team).map(id => agents.find(s => s.session_id === id && !s.archived)).filter(Boolean);
    if (!pins.length) return '';
    let html = '';
    for (const s of pins) {
        const i = sessionStateInfo(s), name = resolveSessionIdentity(s) || s.display_name || s.name || 'Agent';
        const tone = i.attention ? 'needs' : i.key === 'working' || i.key === 'compacting' ? 'working' : '';
        const row = `<button type="button" class="list-row team-pin-row" ${phone ? 'data-on-click="phone-solo-open"' : 'data-on-click="session-open"'} data-name="${escapeAttr(s.name)}" data-agent-type="${escapeAttr(s.agent_type)}" data-session-id="${escapeAttr(s.session_id)}" data-server="${escapeAttr(sessionServer(s))}"><span class="team-pin-name">${escapeHtml(name)}</span><span class="team-pin-state ${escapeAttr(tone)}">${escapeHtml(i.label)}</span></button>`;
        html += phone ? row : `<li>${row}</li>`;
    }
    return phone ? `<div class="team-pins" role="group" aria-label="${escapeAttr(`Pinned in ${teamName}`)}">${html}</div>` : `<ul class="team-pins" aria-label="${escapeAttr(`Pinned in ${teamName}`)}">${html}</ul>`;
}
