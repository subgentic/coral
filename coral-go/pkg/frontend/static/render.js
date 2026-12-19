/* Rendering functions for session lists, chat history, and status updates */

// Load order only (#4996): the imports below with no names are loaded for what the module registers at load, in the order this module imported them before the split (the startup-sequence golden records it).
import './model_labels.js';
import { importOnce, loadedModule } from './import_once.js';
import { isPhoneLayout } from './phone_layout.js';
import { state } from './state.js';
import { refreshGoalCardSoon } from './launch_cards.js';
import './settings_lists.js';
import './hub_access.js';
import { sessionServer, noteBoardLabels, sessionTeamKey, normServer } from './server_base.js';
import './sleeping_view.js';
import './knowledge_distill.js';
import { escapeHtml, showToast } from './utils.js';
import { MENU_KEYS, menuMove } from './menu_keys.js';
import { registerActions, idOf, tokenOf, textOf } from './actions.js';
import './live_chat.js';
import './tags.js';
import './folder_tags.js';
import { updateSectionVisibility } from './sidebar.js';
import { isStaleSession, serversShown, serverGroupHeaderHtml } from './server_status.js';
import { syncMobileAgentList } from './mobile.js';
import { refreshTeamAvailabilityIfChanged } from './team_availability.js';
import { liveListRendered, markReady } from './ready.js';
import { morphHtml } from './dom_morph.js';
import { pinnedFolders } from './pinned_folders.js';
import { LOCAL_SERVER } from './server_base.js';
import { machineState } from './launch_server.js';
import { syncHubFirstRun, hubEmptyListHtml, fillHubPending } from './hub_first_run.js';
import './format.js';
import { registerLiveListRenderer, redrawLiveList, liveListEl } from './list_hooks.js';
import { buildSessionTooltip } from './session_state.js';
import './board_accents.js';
import { followServerOrder } from './list_order.js';
import { _isServerCollapsed, _openServerDetails } from './server_rows.js';
import { _attachDragListeners, _renderSessionItem, _within, syncDisplayMenu, isGroupedByServer, inView } from './session_rows.js';
import './confirm_dialog.js';
import { getAgentFilter, setAgentFilter, getListFilters, setListFilters } from './agent_filter.js';
import { isFiltered as _listFiltered, EMPTY as _NO_LIST_FILTERS } from './agent_list_filters.js';
import { syncAgentListBars } from './agent_list_bar.js';
import { syncGroupToggle } from './group_collapse.js';
import { browserLocal } from './safe_storage.js';
import { getTeamTokenUsage } from './token_usage_ui.js';
import { _renderSidebarRail } from './sidebar_rail.js';
import { _passesFilters, _pinMatchesFilter } from './list_filter_match.js';
import { _renderGroups } from './group_cards.js';
import { UPDOWN, W, dirOf, menu, withAgent, withBoard } from './action_helpers.js';
// Every row the keys walk: the same list as kbd_areas.js LIST_STOPS, so Up and Down never skip a team row, a folder or an asleep fold (task #26588).
const LIST_STOPS = 'li.desktop-team-row > .desktop-team-line > .desktop-team-line1 > button:first-child, li.session-group-header, li.session-group-item[data-session-id], li.sleeping-summary-row:not(.sleep-gone-row) > button, li.teams-show-all.teams-asleep-row > button';
export { KILL_LOG_NOTE, KILL_LOG_NOTE_MANY, RESET_LOG_NOTE, attachDirect, killSessionDirect, restartDirect, restartSameDirect, showInfoDirect, toggleAgentArchive, toggleAgentSleep, sleepTerminalGone, setAgentAutoSleep, setKeepFullAccess } from './agent_actions.js';
export { copyFolderPath, hideAlertModal, hidePromptModal, showAlertModal, showPromptModal } from './prompt_modals.js';
export { killBoard, killGroup, saveTeamFromSidebar, shareAgentTeam, toggleTeamSleep } from './team_actions.js';
export { expandSleepingGroup, toggleGroupByTeam, toggleShowServer, toggleRowLine } from './list_display_settings.js';
export { renderHistoryChat, renderHistoryNodes, renderHistorySessions } from './history_list.js';
export { updateSessionBranch, updateSessionFolder, updateSessionModel, updateSessionStatus, updateSessionSummary, updateWaitingIndicator } from './session_header_updates.js';
export { distillTeamKnowledge, showTeamTokenUsage, updateHistoryTokenUsage, updateTokenUsage } from './token_usage_ui.js';
export { groupHeaderKey, teamHeaderKey, toggleGroupCollapse } from './group_collapse.js';
export { hideConfirmModal, showConfirmModal } from './confirm_dialog.js';
export { syncDisplayMenu } from './session_rows.js';
export { moveGroupDown, moveGroupUp, moveSessionDown, moveSessionUp } from './list_order.js';
export { setBoardAccentColor } from './board_accents.js';
export { buildSessionTooltip, commandPlaceholder, startingPlaceholder, deriveSessionState, resolveSessionIdentity, sessionStateInfo, terminalDotClass, applyTerminalDot } from './session_state.js';
// The board chat (board_chat.js, about 21 KB) loads when an agent on a board is first shown, not at start (page weight): these are the same calls, answered once the file is in. Hiding and the
// actions on its own markup need no load: with the file not loaded there is no chat panel to hide or to click.
const boardChatNow = () => loadedModule('./board_chat.js');
let _boardChatWant = 0; // a hide, even one made before the file is in, wins over a show that is still waiting for it: the agent chosen last is the one on screen
export const showBoardChatTab = (...args) => { const mine = ++_boardChatWant; return importOnce('./board_chat.js', 'the board chat').then(m => { if (mine === _boardChatWant) m.showBoardChatTab(...args); }).catch(() => {}); };
export const hideBoardChatTab = (...args) => { _boardChatWant++; return boardChatNow()?.hideBoardChatTab(...args); };

/* ── Helpers ────────────────────────────────────────────────────────── */

/* ── Agent Avatars ──────────────────────────────────────────────────── */





   // bumped whenever the board chat panel is rebuilt, to drop stale loads








// ── Confirm Modal ────────────────────────────────────────────────────










// Redraw the team menus once the Coral Hub's access list is in (#3443).
document.addEventListener('coral:server-access-loaded', () => { if (state.liveSessions) redrawLiveList(); });











// ── Server info in the agent list (#3085) ────────────────────────────────















// ── Agent search (sidebar) ────────────────────────────────────────────

let _filteredMatches = [];




export function filterLiveAgents(value) {
    setAgentFilter((value || '').trim().toLowerCase());
    redrawLiveList();
    syncSearchAllChats(value);
}

/** The line under the agent search that offers the same words as a search of every chat (#10050): shown while there is something typed, naming it. */
function syncSearchAllChats(value) {
    const q = (value || '').trim(), b = document.getElementById('agent-search-all-chats'), x = document.getElementById('agent-search-clear');
    if (x) x.hidden = !q; // a visible clear while the box holds words (#10357)
    if (!b) return;
    const text = q ? `Search all chats for \u201c${q.length > 40 ? q.slice(0, 40) + '\u2026' : q}\u201d` : '';
    if (b.textContent !== text) b.textContent = text;
    b.hidden = !q;
}

/** Enter opens the first match; Escape clears the search. */
export function agentSearchKey(e) {
    if (e.key === 'Escape') {
        e.target.value = '';
        filterLiveAgents('');
    } else if (e.key === 'Enter') {
        const usable = _filteredMatches.filter(s => !isStaleSession(s));
        const first = usable.find(s => !s.sleeping) || usable[0];
        if (first) window.selectLiveSession?.(first.name, first.agent_type, first.session_id || '', sessionServer(first));
    }
}

/** Render the agent list now (user actions, which may read the DOM right after).
 *  A pending scheduled render is dropped: this one shows the latest list. */
let _listLoaded; // the first list from the server is in (api.js): a render before it (a pin, a feed message, a folder's tags asks for one) draws the empty cache and is not 'ready' (task #24851)
let _listFailed; // the first list load failed (api.js): the list says what it has in its usual words, not "Getting Coral ready" for ever (task #26872)
export const liveListFailed = () => { _listFailed = 1; redrawLiveList(); };
// A first list that neither arrives nor fails (the fetch has no timeout) says so after 30 s, with a Reload (task #26921). 30 s: the server's first list is about 1 s (32 agents, 640 MB of transcripts, task #26920), and the Hub calls a feed silent for 30 s stale.
setTimeout(() => { const t = !_listLoaded && !_listFailed && document.querySelector('.agents-loading-notice [hidden]'); if (t) { t.hidden = false; t.previousSibling.hidden = true; } }, 30000); // sidebar.html holds the text and the Reload (update_banner.js's action), so the start path carries only this
export function renderLiveSessions(sessions, loaded) {
    _listLoaded ||= loaded;
    if (_scheduledRender) { cancelAnimationFrame(_scheduledRender); _scheduledRender = 0; }
    followServerOrder(sessions); // a replaced agent's place was moved to its new id on the server (#4943)
    noteBoardLabels(sessions); // board_label beside board_project (#3536): what keyLabel shows
    syncHubFirstRun(); // Coral Hub with no machine connected: the first-run screens (#4586)
    if (!_renderLiveSessions(sessions) && _listLoaded) liveListRendered(Array.isArray(sessions) ? sessions.length : 0); // window.__coralReady (#3118); a render that returns 1 has not drawn its rows (the list by status is still loading) and its redraw reports it, so ready never comes before the rows
}

// High-frequency callers (the live feed, the team-availability refresh after a
// render, a tab coming back) schedule instead: a burst becomes one render of
// state.liveSessions in the next animation frame (#3121). A hidden tab renders
// nothing until it is shown again (visibilitychange renders then).
let _scheduledRender = 0;
const _moduleRedraw = {}; // one redraw per lazy module the list waits for, not one per render made while it loads: a phone's first open queued several, drawn back to back in one frame (task #27259). A failed load is forgotten, so a later render asks again (importOnce retries it, #3116)

let _lastListHtml = '';
/** The markup of the last agent-list render (for the suite that checks the
 *  incremental DOM update equals a fresh parse of it). */
export function lastLiveListHtml() { return _lastListHtml; }
export function scheduleLiveSessionsRender() {
    if (_scheduledRender) return;
    _scheduledRender = requestAnimationFrame(() => { _scheduledRender = 0; renderLiveSessions(state.liveSessions || []); });
}

/** Run a scheduled render now (for code that needs the list in the DOM at once). */
export function flushLiveSessionsRender() {
    if (_scheduledRender) renderLiveSessions(state.liveSessions || []);
}

registerLiveListRenderer(renderLiveSessions); // the hook other modules redraw through (list_hooks.js)

/** The session a list row shows (by id and server, by name when the row has no id). */
function _rowSession(item) {
    const id = item.dataset.sessionId, server = item.dataset.server, name = item.dataset.name;
    const same = x => (id ? x.session_id === id : x.name === name) && sessionServer(x) === server;
    return (state.liveSessions || []).find(same) || null;
}







const HOVER_CARD_DELAY_MS = 800; // how long the pointer rests on an agent row before its card opens (#9999)

// Puts the markup in the list and wires what is new: tooltips, drag and drop, team token usage, the keyboard focus the redraw took, and the phone's page.
export function applyListHtml(list, html, focusedSid, focusedInMenu) { return _applyListHtml(list, html, focusedSid, focusedInMenu); } // the Teams list (desktop_teams.js) draws through the same path: morph, tooltips, drag and drop, the last html (task #27886, item 4)
function _applyListHtml(list, html, focusedSid, focusedInMenu) {
    // Only the parts that changed are re-parsed; unchanged rows keep their nodes,
    // listeners and late-filled text (#3121). `added` is what is new.
    _lastListHtml = html;
    const added = morphHtml(list, html);

    // Attach hover listeners for fixed-position tooltips (new rows only)
    for (const item of _within(added, ".session-group-item")) {
        const tip = item.querySelector(".session-tooltip");
        if (!tip) continue;
        const show = () => {
            // Built when the pointer (or the keyboard) comes, from the session as it is now: a row carries an empty tooltip until then (#4497; the table was built for every row on every render).
            const sess = _rowSession(item), label = item.querySelector('.session-label');
            if (sess) tip.innerHTML = buildSessionTooltip(sess, { nameCut: !!label && [label, ...label.querySelectorAll('*')].some(e => e.scrollWidth > e.clientWidth + 1), inTeam: !!item.closest('.session-board-card, .desktop-team-row') });
            const rect = item.getBoundingClientRect();
            tip.style.left = rect.right + 8 + "px";
            tip.style.top = rect.top + "px";
            tip.style.display = "block";
        };
        let wait = 0;
        const hide = () => { clearTimeout(wait); tip.style.display = "none"; };
        // The pointer has to rest: a card that opened as the pointer passed covered the chat (#9999, the beta tester); the keyboard gets it at once (#9831)
        item.addEventListener("mouseenter", () => { clearTimeout(wait); wait = setTimeout(show, HOVER_CARD_DELAY_MS); });
        item.addEventListener("mouseleave", hide);
        // A control in the row has a tooltip of its own (the ⋯ button's "More actions"): while the pointer is on one the card is closed and does not open, so the two never show together (#11423, it covered the card's Last action row). Back on the row's own space the card waits again.
        item.addEventListener("mouseover", (e) => {
            const onControl = !!(e.target.closest && e.target.closest("button, a, [role=button], [role=menuitem]"));
            if (onControl) hide();
            else if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest("button, a, [role=button], [role=menuitem]") && tip.style.display !== "block") { clearTimeout(wait); wait = setTimeout(show, HOVER_CARD_DELAY_MS); }
        });
        // The same tip for the keyboard (#9831: a cut name was readable only with a mouse): it shows when the keyboard puts focus on the row or a control in it, goes when focus leaves the row or on Escape, and takes no focus (the row's name for a screen reader is its own, unchanged).
        item.addEventListener("focusin", (e) => { if (e.target.matches(":focus-visible")) show(); });
        item.addEventListener("focusout", (e) => { if (!item.contains(e.relatedTarget)) hide(); });
        // Consume the dismissal so area navigation does not also move focus to the top tabs.
        item.addEventListener("keydown", e => {
            if (e.key === "Escape" && tip.style.display === "block") {
                e.preventDefault();
                hide();
            }
        });
    }

    // Attach drag-and-drop listeners for reordering
    _attachDragListeners(list, added);

    // Populate team token usage (non-blocking; kept cards keep their text)
    _within(added, '.team-token-usage[data-board]').forEach(el => {
        getTeamTokenUsage(el.dataset.board).then(text => {
            if (text) el.textContent = ' · ' + text;
        });
    });

    // Restore keyboard focus to the same agent after the rebuild
    if (focusedSid) {
        const again = list.querySelector(`.session-group-item[data-session-id="${CSS.escape(focusedSid)}"]`);
        // A control inside the row that morphHtml already put focus back on (the team's button, a row's own button) keeps it; the row takes it only where it had none.
        if (again && (focusedInMenu || !again.contains(document.activeElement))) (focusedInMenu && again.querySelector('.sidebar-kebab-btn') || again).focus({ preventScroll: true });
    }

    // The phone's page takes the list itself (it is not copied: #4497)
    syncMobileAgentList();

}

// Keep sidebar status aligned with the team availability API (see below).
function _refreshTeamBadges(sessions) {
    // Keep sidebar status aligned with the team availability API. The first
    // render uses the transcript state; the cached API snapshot replaces it
    // asynchronously when an assigned task is idle.
    // Re-render from the current list (not this call's, which may be stale by
    // the time the snapshot lands) and only when a badge actually changed.
    const teams = [...new Set(sessions.map(s => sessionTeamKey(s)).filter(Boolean))];
    for (const team of teams) {
        refreshTeamAvailabilityIfChanged(team).then(changed => {
            if (changed) scheduleLiveSessionsRender(); // several teams changing: one render
        });
    }
}

/** The list with nothing in it because of what is typed or chosen: it says which, and has the button that undoes it (#10357: it said "Clear the filters" with none set, while words from another page sat in the search box). */
const emptyList = () => loadedModule('./agent_list_empty.js') || (importOnce('./agent_list_empty.js').then(() => { redrawLiveList(); refreshGoalCardSoon(); }), null);
const emptyListHtml = n => emptyList()?.emptyListHtml(n) || 'Loading…';
const phoneWelcome = () => emptyList()?.phoneWelcome() || '';

// One Tab stop for the whole agent list (#10579, like the Inbox's list): the row the keyboard was last on, else the open agent, else the first row that is shown; Up, Down, Home and End move between the rows.
// It is written into the markup (the same string is drawn and parsed again), so a redraw never has two stops.
let rowStop = ''; // the session id of the row the keyboard moved to
document.addEventListener('coral:agent-selected', () => { rowStop = ''; }); // a selected agent becomes the list's single Tab stop (#26953 S2)
function oneRowStop(html) {
    const rows = [...html.matchAll(/<li\b[^>]*?\bclass="session-group-item([^"]*)"[^>]*?data-session-id="([^"]*)"/g)];
    if (!rows.length) return html;
    const stop = (rows.find(m => m[2] === rowStop) || rows.find(m => / active /.test(`${m[1]} `)) || rows[0])[2];
    return html.replace(/(<li\b[^>]*?\bclass="session-group-item[^"]*"[^>]*?)tabindex="0"([^>]*?data-session-id="([^"]*)")/g, (all, a, b, sid) => `${a}tabindex="${sid === stop ? 0 : -1}"${b}`);
}

function _renderLiveSessions(sessions) {
    // Single-agent popout: the sidebar is chrome. Never render rows there —
    // they would carry session ids and destructive kebab actions into the DOM.
    if (document.body.classList.contains('popout-mode')) {
        const list = liveListEl();
        if (list) list.innerHTML = '';
        return;
    }

    syncDisplayMenu();
    const unfilteredCount = sessions.length;
    const everyAgent = sessions;
    if (getAgentFilter() || _listFiltered(getListFilters())) sessions = sessions.filter(_passesFilters);
    _filteredMatches = sessions;
    syncAgentListBars(everyAgent, sessions.length); // the list bar's options, filters and count (agent_list_bar.js)
    // Archived agents leave the main list, its groups and counts; they are
    // listed in their own section at the bottom.
    const archived = sessions.filter(s => s.archived && !s.team_archived); // an archived team's agents are not listed here either: nothing of the team is in the sidebar (#21850)
    sessions = sessions.filter(s => !s.archived);

    _renderSidebarRail(sessions);
    const SG = loadedModule('./status_groups.js') || (_moduleRedraw.sg ||= importOnce('./status_groups.js').then(redrawLiveList, () => { _moduleRedraw.sg = null; markReady('liveList'); }), 0); // the list by status (#21466), the default, and its Team | Status switch: asked for with the first draw, empty or not (small, and not at start)

    // Task #26872 (the Operator: "lets put a getting coral ready banner while we load things in"): until the first list is in, the list keeps sidebar.html's "Getting Coral ready…"
    // (the phone's Agents page moves this same list, #4497), not "No live sessions" or the welcome cards; left alone, a screen reader hears it once. The section stays open for it
    // (an empty section shuts itself, below) unless the person shut it.
    if (!_listLoaded && !_listFailed && !unfilteredCount) { const s = liveListEl()?.closest('.sidebar-section'); if (s && !s.dataset.manualCollapse) s.classList.remove('collapsed'); return; }
    updateSectionVisibility('live-sessions', unfilteredCount + pinnedFolders().length); // before the Teams draw too: the first draw has no agents and shuts the section, which only this reopens (task #26468)
    const list = liveListEl();
    // Pinned folders count too: the list shows them with no agents (#3630).
    const pinsShown = pinnedFolders().filter(_pinMatchesFilter).length;

    if (!sessions.length && !archived.length && !pinsShown) {
        list.classList.remove('desktop-teams-list');
        loadedModule('./desktop_teams.js')?.syncHeader(null);
        // Coral Hub with no machine connected: say what to do (the same list is the phone's Agents page), not just that there is nothing
        list.innerHTML = (!unfilteredCount && hubEmptyListHtml(machineState())) || `<li class="empty-state empty-state-tight empty-plain">${emptyListHtml(unfilteredCount)}</li>${unfilteredCount ? '' : phoneWelcome()}`; if (!unfilteredCount) refreshGoalCardSoon();
        fillHubPending(list); // a waiting computer's name, as text (#11463)
        syncGroupToggle(); // no groups drawn: the header toggle goes
        return;
    }

    _wireListKeyboard(list);
    _wireListKeyboard(document.getElementById('mobile-agent-list'));
    if (SG && SG.renderTeams(_filteredMatches)) { _refreshTeamBadges(sessions); return; }
    // Re-render replaces every row: remember which row had keyboard focus.
    const focusedRow = document.activeElement?.closest?.('.session-group-item[data-session-id]');
    const focusedSid = focusedRow?.dataset.sessionId;
    // Focus inside the row's action menu (or on its button) goes back to the button when the row is redrawn, not to the row (#4621).
    const focusedInMenu = !!(focusedRow && document.activeElement.closest('.sidebar-kebab-wrapper'));

    const groupByTeam = browserLocal.get('coral-group-by-team') !== 'false';


    // The servers UI (#3085): with two or more servers the groups below are
    // wrapped in collapsible server headers (the search-row pill was removed, #4932).

    const usage = loadedModule('./usage_limit.js');
    if (!usage && sessions.some(s => s.blocked?.kind === 'usage_limit')) _moduleRedraw.usage ||= importOnce('./usage_limit.js').then(() => redrawLiveList(), () => { _moduleRedraw.usage = null; });
    usage?.scheduleUsageLimitRefresh(sessions, redrawLiveList);
    let html = usage?.usageLimitSummary(sessions, escapeHtml) || ''; // a limited agent stays in its team (task #22879)
    if (!SG) return 1; // the list by status (#21466) draws once its module is in (asked for above)
    if (!state.computerOrder && serversShown().length) importOnce('./computer_order.js'); // two or more computers: their own order, Move up / down and dragging (#27126)
    const wrap = (agents, draw) => { // the Computer box (#21685): a header per computer, the list's view inside it
        if (!isGroupedByServer()) return draw(agents);
        let h = '';
        for (const e of serversShown()) {
            const own = agents.filter(x => sessionServer(x) === e.id), collapsed = _isServerCollapsed(e.id);
            h += serverGroupHeaderHtml(e, own.filter(inView).length, collapsed, _openServerDetails.has(e.id)); // its agents awake, as every group header counts (task #22328)
            if (!collapsed) h += draw(own, e.id);
        }
        return h;
    };
    const st = SG.lay(sessions, archived, _renderSessionItem, wrap);
    html += st ? st.h : wrap(sessions, (own, id) => _renderGroups(own, groupByTeam, id === undefined || id === LOCAL_SERVER));

    html = oneRowStop(html);
    // A row's open menu stays open across the redraw (#10786, Beta #10775): the list is drawn again every few seconds and the new row's menu starts closed, so a person who looked at the open menu and then clicked Rename clicked what was under it.
    const menuOpenFor = [...list.querySelectorAll('.sidebar-kebab-menu')].find(m => m.style.display !== 'none')?.closest('.session-group-item[data-session-id]')?.dataset.sessionId || '';
    const itemLabel = menuOpenFor && document.activeElement && document.activeElement.closest?.('.sidebar-kebab-menu') ? document.activeElement.textContent.replace(/\s+/g, ' ').trim() : ''; // the keyboard was on an item of the open menu: it goes back to that item
    _applyListHtml(list, html, focusedSid, focusedInMenu);
    if (menuOpenFor) {
        const btn = list.querySelector(`.session-group-item[data-session-id="${CSS.escape(menuOpenFor)}"] .sidebar-kebab-btn`);
        if (btn && btn.nextElementSibling && btn.nextElementSibling.style.display === 'none') window.toggleSidebarKebab?.(btn);
        if (itemLabel && btn) [...btn.nextElementSibling.querySelectorAll('.overflow-menu-item, [role=menuitem]')].find(i => i.textContent.replace(/\s+/g, ' ').trim() === itemLabel)?.focus({ preventScroll: true });
    }
    syncGroupToggle(); // the header's Collapse / Expand toggle reads the headers just drawn (#4947)
    _refreshTeamBadges(sessions);
}

// Hidden tabs skip availability polls; catch up as soon as the tab is shown.
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.liveSessions?.length) redrawLiveList(); // also drops a frame scheduled while hidden
});


 




/** Delegated keyboard selection for a list container (survives the mobile
 *  cloneNode, which drops element listeners). Enter/Space on a focused row
 *  selects it; events from the kebab, the open-tab anchor or the sparkle are
 *  left to those controls; Escape closes any open kebab. */
function _wireListKeyboard(container) {
    if (!container || container.dataset.kbWired) return;
    container.dataset.kbWired = '1';
    container.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (window.closeSidebarKebabs) window.closeSidebarKebabs({ restoreFocus: true });
            return;
        }
        const row = e.target.closest ? e.target.closest('.session-group-item') : null;
        if (!row || e.target !== row) return; // only the row itself, never its inner controls
        if (!e.altKey && !e.ctrlKey && !e.metaKey && MENU_KEYS.has(e.key)) { // Up and Down move between the rows, Home and End to the ends: the list is one Tab stop (#10579)
            const rows = [...container.querySelectorAll(LIST_STOPS)].filter(r => r.getClientRects().length && !r.disabled), to = rows[menuMove(e.key, rows.length, rows.indexOf(row))];
            e.preventDefault();
            if (!to) return;
            if (to.matches('.session-group-item')) { // an agent row is the list's Tab stop; a team row, a folder and an asleep fold take the keyboard without becoming it
                rowStop = to.dataset.sessionId || '';
                for (const r of container.querySelectorAll('.session-group-item')) r.tabIndex = r === to ? 0 : -1;
            }
            to.focus();
            loadedModule('./desktop_teams.js')?.syncTeamStops(container); // the Teams view keeps one stop per team (task #27813)
            return;
        }
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
            e.preventDefault(); // Space must not scroll the pane or start a drag
            row.click();
        }
    });
}



 








registerActions({
    // The page's first stop for the keyboard (#290): the start of the main area (not the area itself: #27057, index.html), without changing the address (a '#main-stage' href would be read as a route).
    'skip-to-main': (el, event) => { event.preventDefault(); document.getElementById('main-start')?.focus(); },
    'skip-to-message': (el, event) => { event.preventDefault(); const box = document.getElementById('command-input'); if (box?.getClientRects().length) box.focus(); else showToast('Open an agent first.'); }, // the sidebar's skip link (#10579)
    'agent-search-clear': () => { const i = document.getElementById('agent-search-input'); if (i) { i.value = ''; i.focus(); } filterLiveAgents(''); },
    'agent-filters-clear': () => { setListFilters(_NO_LIST_FILTERS); redrawLiveList(); },
    'kebab-close': (el, event) => { event.stopPropagation(); window.closeSidebarKebabs(); },
    'kebab-toggle': (el, event) => { event.stopPropagation(); window.toggleSidebarKebab(el, event); },
    'team-menu-more': (el, event) => { event.stopPropagation(); const more = document.getElementById(el.getAttribute('aria-controls')); if (!more) return; more.hidden = !more.hidden; el.setAttribute('aria-expanded', String(!more.hidden)); }, // the team menu's six first, the rest under More: the menu stays open (#10549)
    'held-why': menu(el => showToast(el.title)), // a touch screen has no hover: a tap says why the message is held (#17898)
    'agent-info': withAgent('showInfoDirect'),
    'agent-kill': withAgent('killSessionDirect'),
    'agent-restart': withAgent('restartDirect'),
    'agent-restart-same': withAgent('restartSameDirect'),
    'agent-rename': withAgent('renameAgent'),
    'agent-instructions': withAgent('editInstructions'),
    'agent-icon': withAgent('setAgentIcon'),
    'agent-attach': withAgent('attachDirect'),
    'agent-sleep': withAgent('toggleAgentSleep', ['sleep', 'wake']),
    'agent-sleep-gone': menu(el => { const ids = String(el.dataset.ids || '').split(',').filter(x => /^[A-Za-z0-9_.:-]{1,128}$/.test(x)).slice(0, 500); if (ids.length) W('sleepTerminalGone')(ids); }), // Sleep all terminal-gone (#13171)
    'agent-auto-sleep': withAgent('setAgentAutoSleep', ['off', 'on']), // the Operator's per-agent switch for auto-sleep (#12111)
    'agent-keep-full-access': withAgent('setKeepFullAccess', ['on', 'off', 'use']), // the Operator's per-Codex-agent Full access across restarts (#14061)
    'agent-archive': withAgent('toggleAgentArchive', ['archive', 'unarchive']),
    'agent-move': menu(el => { const sid = textOf(el.dataset.sessionId); if (sid && UPDOWN[el.dataset.dir]) W(el.dataset.dir === 'up' ? 'moveSessionUp' : 'moveSessionDown')(sid); }),
    'team-sleep': menu(el => { const b = textOf(el.dataset.board); if (b && ['sleep', 'wake', 'archive', 'restore'].includes(el.dataset.mode)) W('toggleTeamSleep')(b, el.dataset.mode); }),
    'team-working-mode': withBoard('showTeamWorkingModeWorkspace'),
    'team-link': withBoard('showTeamLinkDialog'),
    'team-tokens': withBoard('showTeamTokenUsage'),
    'team-availability': withBoard('showTeamAvailabilityWorkspace'),
    'team-share': withBoard('shareAgentTeam'),
    'team-save': withBoard('saveTeamFromSidebar'),
    'team-distill': withBoard('distillTeamKnowledge'),
    'team-reset': withBoard('resetTeam'),
    'team-kill': withBoard('killBoard'),
    'team-add-agent': menu(el => { const b = textOf(el.dataset.board); if (b) W('showAddAgentToBoard')(b, dirOf(el) || ''); }),
    'team-add-terminal': menu(el => { const b = textOf(el.dataset.board); if (b) W('launchTerminalToBoard')(b, dirOf(el) || ''); }),
    'team-accent': (el, event) => { event.stopPropagation(); const b = textOf(el.dataset.board); if (b) window.setBoardAccentColor(b); window.closeSidebarKebabs(); },
    'team-health': (el, event) => { event.stopPropagation(); const b = textOf(el.dataset.board); if (b) window.showTeamWorkingModeWorkspace(b, { section: 'health' }); }, // open the setting represented by the pulse icon
    'group-move': menu(el => { const g = textOf(el.dataset.group); if (g && UPDOWN[el.dataset.dir]) W(el.dataset.dir === 'up' ? 'moveGroupUp' : 'moveGroupDown')(g); }),
    'group-kill': menu(el => { const g = textOf(el.dataset.group); if (g) W('killGroup')(g); }),
    'group-collapse': el => { const g = textOf(el.dataset.group); if (g) window.toggleGroupCollapse(g); },
    'group-header-key': (el, event) => window.groupHeaderKey(event, el),
    'team-header-key': (el, event) => window.teamHeaderKey(event, el),
    'team-name-open': el => { const b = textOf(el.dataset.board); if (b) window.openTeamPage(b); },
    'group-chevron': (el, event) => { event.stopPropagation(); const g = textOf(el.dataset.group); if (g) window.toggleGroupCollapse(g); },
    'group-more-expand': el => { const g = textOf(el.dataset.group); if (g) { const k = `coral-more-expanded:${g}`; browserLocal.set(k, browserLocal.get(k) === 'true' ? 'false' : 'true'); redrawLiveList(); requestAnimationFrame(() => requestAnimationFrame(() => [...document.querySelectorAll('.folder-more-row')].find(r => r.dataset.group === g)?.querySelector('.row-btn')?.focus({ preventScroll: true }))); } }, // a folder's "Show 19 more" (#10319): the keyboard stays on that row once the list is drawn again
    'group-sleeping-expand': el => { const g = textOf(el.dataset.group); if (g) window.expandSleepingGroup(g); },
    'folder-tag': menu(el => { const g = textOf(el.dataset.group); if (g) window.showFolderTagDropdown(g, el.closest('.session-group-header')); }),
    'folder-add-agent': menu(el => { const d = dirOf(el); if (d) W('showAddStandaloneAgent')(d, textOf(el.dataset.server) || ''); }),
    'folder-add-terminal': menu(el => { const d = dirOf(el); if (d) W('launchStandaloneTerminal')(d, textOf(el.dataset.server) || ''); }),
    'folder-launch-default': menu(el => { const d = dirOf(el); if (d) W('launchDefaultAgent')(d, textOf(el.dataset.server) || ''); }),
    'folder-copy': (el, event) => { event.stopPropagation(); const d = dirOf(el); if (d) window.copyFolderPath(d); },
    'folder-pin': menu(el => { const d = dirOf(el); if (d && (el.dataset.mode === 'pin' || el.dataset.mode === 'unpin')) W(el.dataset.mode === 'pin' ? 'pinFolder' : 'unpinFolder')(d, textOf(el.dataset.server) || ''); }),
    'wf-run-open': menu(el => { const id = idOf(el.dataset.runId); if (id) window.selectWorkflowRun(id); }),
    // A row (or a rail tile) opens its agent.
    'session-open': (el, event) => {
        const sid = textOf(el.dataset.sessionId) || '';
        const name = textOf(el.dataset.name), type = tokenOf(el.dataset.agentType), c = state.currentSession;
        if (sid && c?.type === 'live' && c.session_id === sid && c.server === normServer(textOf(el.dataset.server)) && document.getElementById('live-session-view')?.getClientRects().length) { if (!isPhoneLayout()) document.getElementById('command-input')?.focus(); else if (event?.detail === 0) { const h = document.getElementById('session-name'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } } return; } // already open: re-entering rebuilt its chat (task #28003)
        if (name && type) window.selectLiveSession(name, type, sid, textOf(el.dataset.server) || '', { pointer: !!event && event.detail > 0, focusChat: !!event && event.detail === 0 }); // a click puts the cursor in the composer; Enter on the row takes the keyboard to the chat too (the box, or the heading on a phone), not leaving it on the row for the next words to go into Search (#10410) (a mouse); Enter on the row leaves focus on it (#9794)
    },
    'history-open': el => { const sid = textOf(el.dataset.sessionId); if (sid) window.selectHistorySession(sid); },
    'history-page': el => { const n = idOf(el.dataset.page); if (n) window.loadHistoryPage(n); },
    'board-open': el => { const b = textOf(el.dataset.board); if (b) window.selectBoardProject(b); },
    'msg-edit-resubmit': el => window.editAndResubmit(el),
    // The board chat panel beside an agent.
    'board-chat-send': el => { const b = textOf(el.dataset.board); if (b) window.__coral._sendBoardChat(b); },
    // Enter sends and Shift+Enter adds a line, as in the chat (#6239; Ctrl/Cmd+Enter still sends); while the @mention list is open the arrow keys, Enter, Tab and Escape drive it. Enter that confirms an IME composition is not a send.
    'board-chat-key': (el, event) => { if (boardChatNow()?._boardMentionKey(event)) return; if (event.key === 'Enter' && !event.isComposing && (!event.shiftKey || event.ctrlKey || event.metaKey)) { event.preventDefault(); const b = textOf(el.dataset.board); if (b) window.__coral._sendBoardChat(b); } },
    'board-chat-mention': (el, event) => { const b = textOf(el.dataset.board); if (b) boardChatNow()?._boardMentionInput(event, b); },
    'board-mention-pick': (el, event) => { event.preventDefault(); const n = textOf(el.dataset.name); if (n) boardChatNow()?._insertBoardMention(n); },
    'board-chat-msg-select': el => { const id = idOf(el.dataset.msgId); if (id) boardChatNow()?._toggleBoardChatMsgSelect(id, el.checked); },
    'board-chat-select-all': () => boardChatNow()?._boardChatSelectAll(),
    'board-chat-select-none': () => boardChatNow()?._boardChatSelectNone(),
    'board-chat-export': () => boardChatNow()?._exportBoardChatSelected(),
    'board-chat-share-dropbox': () => boardChatNow()?._shareBoardChatSelected(), // #14944
    'board-chat-select-cancel': () => boardChatNow()?._cancelBoardChatSelect(),
});
