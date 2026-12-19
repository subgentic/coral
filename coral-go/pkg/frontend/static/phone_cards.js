/* The phone's Agents cards (task #24652, the Operator's approved proposal of task #24650; the cards of #11096/#11116 as they were before #22105): at 600 px and narrower each agent row
 * carries a round avatar (the agent's initial in its team's colour) and a two-line preview of its last message, and the list has the "N need you" / "N working" chips over it. Loaded only on such a
 * screen (session_rows.js asks for it, then draws the list again), so a desktop's start path and its rows' markup carry none of it. agent_rows.css draws the card. */
import { loadStyles } from './lazy_styles.js';
await loadStyles('agent_rows.css'); // Phone Teams/Agents cannot depend on visiting Status to load their card and row styles (#27886).
import { escapeHtml, escapeAttr } from './utils.js';
import { sessionGoalText, presentationSessionState } from './session_state.js';
import { getListFilters, setListFilters } from './agent_filter.js';
import { redrawLiveList } from './list_hooks.js';
import { state } from './state.js';
import { sessionTeamKey } from './server_base.js';
import { getAgentColor } from './agent_colors.js';
import { _getBoardColor } from './board_accents.js';
import { registerActions } from './actions.js';

const CHIPS = '<div class="phone-chips" role="group" aria-label="Show"><button class="chip phone-chip phone-chip-need" type="button" data-phone-chip="needs_input" data-on-click="phone-home-filter" aria-pressed="false" hidden></button><button class="chip phone-chip" type="button" data-phone-chip="working" data-on-click="phone-home-filter" aria-pressed="false" hidden></button></div>';

/** The chips: after the list header's title (the header is built by mobile.js before the list is drawn), once each draw. "N need you" and "N working" count every agent in the feed and
 *  filter the list (the State filter, pressed while on); a chip with no agent is not drawn. */
let chipsQueued = false;
function syncChips() {
    chipsQueued = false;
    const title = document.querySelector('#mobile-agent-list .mobile-list-header > .mobile-list-title');
    if (title && !title.parentElement.querySelector(':scope > .phone-chips')) title.insertAdjacentHTML('afterend', CHIPS);
    const counts = { needs_input: 0, working: 0 }, f = getListFilters();
    for (const s of state.liveSessions || []) { const k = presentationSessionState(s); if (k in counts) counts[k]++; } // the State filter's groups for these two are the keys themselves (agent_list_filters.js stateGroup)
    for (const chip of document.querySelectorAll('[data-phone-chip]')) {
        const key = chip.dataset.phoneChip, n = counts[key], on = f.state === key;
        chip.hidden = !n && !on;
        chip.textContent = key === 'needs_input' ? `${n} need you` : `${n} working`;
        chip.setAttribute('aria-pressed', String(on));
    }
}
const ensureChips = () => { if (!chipsQueued) { chipsQueued = true; queueMicrotask(syncChips); } };

/** The card's parts, first in the row's info: the avatar (the initial in the team's own colour, else one per team, else one per CLI) and the preview (agent_rows.css puts the avatar at the card's
 *  left and the preview under the name). */
export function cardHtml(s, identity, groupName) {
    ensureChips();
    const team = sessionTeamKey(s) || groupName || '';
    const color = (team && _getBoardColor(team)) || getAgentColor(team ? `team:${team}` : `cli:${s.agent_type || ''}`);
    const initial = (Array.from(String(identity || '?'))[0] || '?').toUpperCase();
    return `<span class="session-avatar" aria-hidden="true" style="--avatar:${escapeAttr(color)}">${escapeHtml(initial)}</span>` + previewHtml(s);
}

/** The preview: the last message from the live row's last_message {role, text, at} (redacted and cut by the server): "You: ..." for the person's words, the agent's own words bare (the card's
 *  name says who); else the goal, else "No messages yet". */
function previewHtml(s) {
    const lm = s.last_message, text = lm && typeof lm.text === 'string' ? lm.text.replace(/\s+/g, ' ').trim() : '';
    const words = text ? (lm.role === 'user' ? `You: ${text}` : text) : (sessionGoalText(s) || 'No messages yet');
    return `<span class="session-preview" aria-hidden="true">${escapeHtml(words)}</span>`;
}

registerActions({
    'phone-home-filter': el => { const f = getListFilters(), key = el.dataset.phoneChip; setListFilters({ ...f, state: f.state === key ? '' : key }); redrawLiveList(); }, // a chip filters the list by its state, pressed again it clears
});
