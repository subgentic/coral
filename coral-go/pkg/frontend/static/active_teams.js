/* The agent list shows the teams that are active (#15744, the Operator via coral-hub: leftover test boards filled the phone drawer): a team with an agent that is awake or a message
 * waiting for one of its agents, newest message first; the rest are one row away (Show all teams), remembered in this browser. The open team is always listed, and so is every team
 * while the search box has words in it. Loaded when the list draws a team (group_cards.js asks for it, so the first paint carries none of these bytes); it also carries the team menu's Needs you item (#17781; a chip on the row until #22105), so the row adds no start-path import of its own. */
import { browserLocal } from './safe_storage.js';
import { registerActions } from './actions.js';
import { redrawLiveList, liveListEl } from './list_hooks.js';
import { escapeHtml } from './utils.js';
import { state } from './state.js';
import { sessionTeamKey, sessionServer } from './server_base.js';
import { _getGroupOrder } from './list_order.js';
import { importOnce } from './import_once.js';
import { getListFilters } from './agent_filter.js';
import { isFiltered } from './agent_list_filters.js';
import { asleepOnly } from './group_cards.js';

const KEY = 'coral-teams-show-all';
let needs = null; // team_row_needs.js, once it is in: it draws the Needs you chip on a team row (#17781)
importOnce('./team_row_needs.js').then(m => { needs = m; }).catch(() => {});
/** The team menu's Needs you item ("" until team_row_needs.js is in; it draws the list again itself). */
export const needsItem = team => needs ? needs.menuItem(team) : '';
export { asleepOnly }; // task #26578's team picker reads the Active/Asleep rule from here; on v2148 it lives in group_cards.js (#26657), so this passes that one copy on
export const FEW = 4; // up to this many teams are listed in the order given
export const newest = list => Math.max(0, ...list.map(s => Date.parse(s.last_message?.at) || 0));
const showingAll = () => browserLocal.get(KEY) === 'true';
// While the search box has words, or a list bar filter (State, Board, Computer; not the sort) is on, every team that matches is listed: a filter for Asleep must show the asleep agents, not fold them (task #26660).
const searching = () => !!(document.getElementById('agent-search-input')?.value || '').trim() || isFiltered(getListFilters());

/** The row under the teams: one folded "1 asleep team" / "N asleep teams" (the teams whose agents are all asleep), or Hide asleep teams once they are listed (task #26576, #26953 S3). A 44 px target. */
const asleepLabel = n => `${n} asleep team${n === 1 ? '' : 's'}`;
const row = (hide, n) => `<li class="teams-show-all teams-asleep-row" style="list-style:none;padding:var(--space-2, 8px) var(--space-3, 12px)"><button type="button" class="btn btn-quiet" style="min-height:44px;width:100%;justify-content:flex-start;text-align:left" data-on-click="teams-show-all" aria-expanded="${hide ? "false" : "true"}">${escapeHtml(hide ? asleepLabel(n) : 'Hide asleep teams')}</button></li>`;

// The order the list last drew, held while a person is working in it (task #26951, beta walk M1): the teams re-sorted by newest message every few seconds, so a right-click or a menu landed on another team. Held while the pointer is over the list, a menu is open or focus is inside it; the open team keeps its place whatever the sort says.
let drawn = [];
// Teams explicitly put to sleep via Sleep team (#26973): move into the asleep fold at once even while their Orchestrator or Team page is still open, until the person opens another view or re-opens / wakes the team.
const slept = new Map();
export function noteTeamSleep(team, sleeping) {
    if (!team) return;
    if (sleeping) slept.set(team, { open: state.selectedTeam || '', sid: state.currentSession?.session_id || '' });
    else slept.delete(team);
    drawn = [];
}
export function clearSlept(team) { if (team) slept.delete(team); }
let touched = false; // the last pointer was a finger or a pen: :hover sticks after a tap, so it holds nothing (task #26966)
for (const t of ['pointerdown', 'pointermove']) document.addEventListener(t, e => { touched = e.pointerType === 'touch' || e.pointerType === 'pen'; }, true);
const held = () => { const l = liveListEl(); return !!l && ((!touched && l.matches(':hover')) || l.contains(document.activeElement) || [...l.querySelectorAll('.sidebar-kebab-menu')].some(m => m.style.display !== 'none')); };
function keepOrder(ranked) {
    // An agent route keeps an abbreviated currentSession: get its team from the ranked feed, scoped to its computer.
    const current = !state.atWelcome && state.currentSession?.type === 'live' && state.currentSession;
    const pinned = state.selectedTeam || (current && ranked.find(([, sessions]) => sessions.some(s => s.session_id === current.session_id && sessionServer(s) === sessionServer(current)))?.[0]);
    const keys = ranked.map(e => e[0]), at = k => { const i = drawn.indexOf(k); return i < 0 ? 1e6 : i; };
    let out = ranked;
    if (held() && drawn.length) out = [...ranked].sort((a, b) => at(a[0]) - at(b[0])); // a team that is new goes after the ones in view (the sort is stable)
    else if (pinned && drawn.includes(pinned) && keys.includes(pinned)) { // the open team stays at its place; the others take the order the sort gave them
        const open = ranked.find(e => e[0] === pinned), rest = ranked.filter(e => e !== open);
        rest.splice(Math.min(drawn.indexOf(pinned), rest.length), 0, open);
        out = rest;
    }
    drawn = out.map(e => e[0]);
    return out;
}
// The phone's Teams list has no pointer to hold it (task #27626, the Operator: 'the teams are switching order on my phone'): it keeps the order it drew until the person
// saves one (Move up / down) or a team moves between Active and Asleep. A team that is new goes after the ones in view; a reload ranks afresh.
let steady = [];
function keepSteady(ranked) {
    const at = k => { const i = steady.indexOf(k); return i < 0 ? 1e6 : i; };
    const out = steady.length ? [...ranked].sort((a, b) => (asleepOnly(a[1]) - asleepOnly(b[1])) || (at(a[0]) - at(b[0]))) : ranked;
    for (const [k] of out) if (!steady.includes(k)) steady.push(k); // a team that drops out of view (a search, the Asleep fold) keeps its place for when it comes back
    return out;
}
const letGo = () => setTimeout(() => { if (!held()) redrawLiveList(); }, 0); // what was held is applied once the person leaves
document.addEventListener('mouseout', e => { const l = liveListEl(); if (l && l.contains(e.target) && !(e.relatedTarget && l.contains(e.relatedTarget))) letGo(); });
document.addEventListener('focusout', e => { const l = liveListEl(); if (l && l.contains(e.target)) letGo(); });

/** The entries ([key, sessions]) to draw: active first, newest message first when the person set no order; the array carries the row under it (.row). A team of only asleep agents is behind the Asleep row at any number of teams. */
export function pick(entries, { hold = false } = {}) {
    const open = state.selectedTeam || '', curSid = state.currentSession?.session_id || '', here = state.currentSession && sessionTeamKey(state.currentSession), ordered = _getGroupOrder().length > 0;
    for (const [k, snap] of slept) if (open !== snap.open || curSid !== snap.sid) slept.delete(k);
    const idle = entries.filter(([k, list]) => asleepOnly(list) && (slept.has(k) || (k !== open && k !== here)));
    let ranked = ordered
        ? [...entries].sort((a, b) => asleepOnly(a[1]) - asleepOnly(b[1]))
        : [...entries].sort((a, b) => (asleepOnly(a[1]) - asleepOnly(b[1])) || (entries.length <= FEW ? 0 : newest(b[1]) - newest(a[1]))); // up to FEW teams keep the order given, as v2.1.47 did: nothing to rank (task #26966, the v2.1.48 scroll walk)
    if (!ordered) ranked = hold ? keepSteady(ranked) : keepOrder(ranked); // a saved order (Move up / down) is the person's own
    const hide = !(showingAll() || searching()) && idle.length > 0, shown = hide ? ranked.filter(e => !idle.includes(e)) : ranked;
    shown.row = idle.length && !searching() ? row(hide, idle.length) : '';
    Object.assign(shown, { idle: searching() ? 0 : idle.length, hide }); // for a list that draws its own row (the phone drawer, #18744)
    return shown;
}

/** Show all teams, or only the active ones: the choice every list shares. Keeps focus on the fold button when toggled by keyboard (Space/Enter, #26953 S1). */
export function toggleShowAll() {
    const active = document.activeElement?.closest?.('[data-on-click="teams-show-all"]');
    const list = active?.closest('#live-sessions-list, #mobile-agent-list');
    browserLocal.set(KEY, showingAll() ? 'false' : 'true');
    redrawLiveList();
    if (active) (list || document).querySelector('[data-on-click="teams-show-all"]')?.focus({ preventScroll: true });
}


registerActions({
    'teams-show-all': toggleShowAll,
});
setTimeout(redrawLiveList, 0); // loaded for the list that asked: draw it again now that the module is registered
