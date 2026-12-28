import { watchShares, withShares } from './shared_computers.js';
import { sharedComputersOn } from './server_base.js';
import { publishArtifactsRev } from './artifacts_feed.js';
import { needsInputAttention } from './display_activity_hint.js';
import { refreshNeedsInputCard } from './needs_input_card.js';
/* WebSocket connection for real-time coral updates */

import { syncSigninLine } from './signin_line.js';
import { setCommandPlaceholder } from './composer_placeholder.js';
import { agentIsStarting, syncSendStarting } from './agent_starting.js';
import { updateModelChip } from './model_chip.js';
import { importOnce } from './import_once.js';
import { state } from './state.js';
import './team_names.js'; // shared startup dependency of attention and chat renderers
import { goToSignIn } from './cloud.js';
import { feedRetryDelay, isStalenessDrift, DRIFT_RENDER_MAX_AGE_MS } from './feed_pacing.js';
import { scheduleLiveSessionsRender, updateSessionStatus, updateSessionSummary, updateSessionBranch, updateSessionFolder, updateSessionModel, updateWaitingIndicator, resolveSessionIdentity, commandPlaceholder, startingPlaceholder, applyTerminalDot } from './render.js';
import { renderLiveJobs } from './live_jobs.js';
import { updateChangedFileCount, followChangedFiles } from './changed_files.js';
import { showWorkflowNotification, showAlertNotification, dbg } from './utils.js';
import { serverWsBase, identityKey, sessionServer, isCloud, applyWsServers, clearWsServerTrustPreviewSigned } from './server_base.js';
import { updateHeaderContext } from './header_context.js';
import { deriveSessionState } from './session_state.js';
import { isPopout, popoutAllowsToastFor, popoutUpdateFromSession, popoutHandleSessionsTick, formatTerminalLabel } from './popout.js';
import { applySleepingView } from './sleeping_view.js';
import { updateServersTabVisibility } from './servers_tab.js';
import { updateInboxTab } from './inbox_tab.js';
import { markReady } from './ready.js';
import { isSignedOut } from './overload.js';
import { recheckSignedOut } from './signed_out.js';
import { syncUnreachableBanner } from './hub_access.js';
import { applyMachineHealth } from './machine_health.js';
import { publishGoalsBrief } from './goals_feed.js';
import { syncAutoAcceptHeader, noteAutoAcceptPauses } from './auto_accept.js';
import { pruneTerminalGone, syncTerminalGoneHeader } from './terminal_gone.js';
import { setText } from './dom_write.js';
import { isPhoneLayout } from './phone_layout.js';
import { agentViewVisible } from './agent_view.js';
import { isRestarting } from './session_overlay.js';

// Reconnect pacing for the live feed. A fixed 5 s retry made every open dashboard reconnect in the same second after
// a hub restart or deploy, and kept retrying forever after the sign-in ended. Retries now back off exponentially
// with jitter (feed_pacing.js). A "session ended" close (4401, sent by the hub) is checked against /auth/session
// first and stops the retries only when that says the browser is signed out (see recheckSignIn).
const FEED_CLOSE_SESSION_ENDED = 4401;
let _feedFailures = 0;
let _lastSidebarRenderAt = 0;

// The page says when the feed has been gone a few seconds, and when it is back (connection_bar.js, #10296): a blip says nothing.
const FEED_DOWN_BAR_MS = 3000;
let _downTimer = 0, _barShown = false, _upCount = 0;
const feedIsUp = () => navigator.onLine !== false && !!state.coralWs && state.coralWs.readyState === 1;
function feedDown() {
    if (_downTimer) return;
    _downTimer = setTimeout(() => {
        _downTimer = 0;
        if (feedIsUp()) return; // the feed is up and the browser is online: nothing to say
        const ups = _upCount;
        importOnce('./connection_bar.js').then(m => {
            if (ups !== _upCount || feedIsUp()) return; // the feed came back while the module was loading: there is nothing for the bar to say, and nothing would take it away (#10500)
            _barShown = true; m.showNoConnection();
        }).catch(() => {});
    }, FEED_DOWN_BAR_MS);
}
// The bar's module is fetched while the server answers (eight seconds after the first feed), not when the feed drops: a stopped server cannot send it, and the page would then say nothing at all (#10536).
let _barWarm = false;
function warmConnectionBar() {
    if (_barWarm) return;
    _barWarm = true;
    setTimeout(() => { importOnce('./connection_bar.js').catch(() => { _barWarm = false; }); }, 8000); // after the page's own first seconds: not a request of the start, nor of a tab's first visit
}
function feedUp() {
    warmConnectionBar();
    _upCount++;
    if (_downTimer) { clearTimeout(_downTimer); _downTimer = 0; }
    if (_barShown) { _barShown = false; importOnce('./connection_bar.js').then(m => m.showBackOnline()).catch(() => {}); }
}

// A browser that goes offline keeps its open socket for a while (DevTools' Offline does): its own word starts the same few seconds, and coming back online ends them.
if (typeof window !== 'undefined') {
    window.addEventListener('offline', feedDown);
    window.addEventListener('online', () => { if (state.coralWs && state.coralWs.readyState === 1) feedUp(); });
}

function scheduleFeedReconnect() {
    if (isSignedOut()) {
        if (_feedFailures < 4) { // a false 401 must not end the feed: re-check sign-in (#6233)
            _feedFailures++;
            feedHooks.schedule(() => { if (isSignedOut()) recheckSignedOut(); }, feedRetryDelay(_feedFailures));
        }
        return;
    }
    _feedFailures++;
    feedHooks.schedule(connectCoralWs, feedRetryDelay(_feedFailures));
}

// Seams for tests. signedOut is what the feed does once the browser is confirmed signed out; the default is the same
// redirect the fetch wrapper in cloud.js performs on a 401. schedule runs a reconnect after the backoff delay; a test
// records the requested delays and runs them faster instead of waiting out the real backoff.
export const feedHooks = {
    signedOut() {
        if (!/^\/(signin|auth|enroll)/.test(location.pathname)) goToSignIn(); // not while the browser is leaving the page (#13102)
    },
    schedule(fn, ms) { setTimeout(fn, ms); },
};

// 4401 says the hub found the session over, but the browser asks before giving up. GET /auth/session answers 200
// with {authenticated:false} for a browser that is really signed out (it never answers 401): only that stops the
// retries and sends the browser to sign in. {authenticated:true}, any other status (the hub answers 503 when it
// cannot check), an unreadable body or a network error mean the close was a blip: reconnect with the backoff.
async function recheckSignIn() {
    try {
        const r = await fetch('/auth/session', { cache: 'no-store', credentials: 'same-origin' });
        if (r.status === 200) {
            const body = await r.json();
            if (body && body.authenticated === false) { feedHooks.signedOut(); return; }
        }
    } catch (e) { /* network trouble or a bad body is not a sign-out */ }
    scheduleFeedReconnect();
}

let _serversSig = '';
function _noteServersChanged() {
    const sig = JSON.stringify([state.serversFresh, (state.servers || []).map(s => [s?.id, s?.owner, s?.shared, s?.label, s?.trust_preview_signed === true, s?.status, s?.online, s?.coral_version, s?.version])]);
    if (sig === _serversSig) return;
    _serversSig = sig;
    document.dispatchEvent(new CustomEvent('coral:servers-updated'));
}

export function connectCoralWs() {
    dbg('connectCoralWs: establishing connection');
    if (sharedComputersOn()) watchShares(() => {
        const data = withShares(state.servers || [], state.liveSessions || []);
        state.servers = data.servers;
        _noteServersChanged();
        updateServersTabVisibility();
        _publishSessions(data);
        _syncViewedSession(data);
        document.dispatchEvent(new CustomEvent('coral:shared-computers'));
    });
    // A dashboard served by this Coral asks for field-level diffs (#3281): a changed agent
    // arrives as only what changed. The Coral Hub's own feed keeps whole rows.
    const url = `${serverWsBase('local')}/ws/coral${isCloud() ? '' : '?diff=fields'}`;

    // A second call must not stack sockets (#5367): the old one is detached and closed first, so its late close neither redraws the feed state nor schedules a second reconnect.
    const old = state.coralWs;
    if (old) { old.onmessage = old.onclose = old.onerror = null; state.coralWs = null; try { old.close(); } catch { /* already closed */ } if (isCloud()) { clearWsServerTrustPreviewSigned(); _noteServersChanged(); } }
    let ws;
    try {
        ws = state.coralWs = new WebSocket(url);
    } catch (e) { dbg('coralWs new', e); state.coralWs = null; scheduleFeedReconnect(); return; }
    const current = () => state.coralWs === ws;
    let disconnectCleared = false;
    const clearOnDisconnect = () => { if (disconnectCleared || !current()) return; disconnectCleared = true; if (isCloud()) { clearWsServerTrustPreviewSigned(); _noteServersChanged(); } };
    ws.addEventListener('open', () => { if (current()) markReady('feed'); }); // window.__coralReady (#3118)
    // The machine-health card shows unknown while the feed is down (#3446).
    ws.addEventListener('open', () => { if (current()) document.dispatchEvent(new CustomEvent('coral:feed-state')); });
    ws.addEventListener('close', () => { if (current()) { clearOnDisconnect(); document.dispatchEvent(new CustomEvent('coral:feed-state')); } });
    ws.addEventListener('open', () => { if (current()) feedUp(); });

    ws.onmessage = (event) => {
        _feedFailures = 0;   // a socket that delivers is healthy; the next drop starts the backoff over
        handleCoralMessage(JSON.parse(event.data));
    };

    ws.onclose = (ev) => {
        dbg('coralWs CLOSE', { code: ev.code, reason: ev.reason });
        clearOnDisconnect();
        feedDown(); // from the handler, not a listener: a test page that detaches the feed (agent_view_harness) says nothing
        if (ev.code === FEED_CLOSE_SESSION_ENDED) { recheckSignIn(); return; }
        scheduleFeedReconnect();
    };

    ws.onerror = (ev) => {
        dbg('coralWs ERROR', ev);
        // Will trigger onclose
    };
}

// A partial row for an agent this page lost (#3281): reload the list, at most every few seconds.
let _lastResync = 0;
function _resyncLiveList() {
    const now = Date.now();
    if (now - _lastResync < 3000) return;
    _lastResync = now;
    importOnce('./api.js').then(m => m.loadLiveSessions()).catch(() => {});
}

/** Identity key of a feed row: (server, session_id || name). */
function _feedKey(s) {
    return identityKey(s.server, s.session_id || s.name);
}

/**
 * Generic merge of a session payload onto the previous snapshot.
 * Fields the server omits keep their old value; anything present in the
 * payload (including explicit null / "" / 0) overwrites. Returns a new
 * object so the previous snapshot is never aliased.
 */
function mergeSession(prev, next) {
    return { ...(prev || {}), ...next,
        display_activity_hint: next.display_activity_hint ?? null,
        display_activity_hint_at: next.display_activity_hint_at ?? null };
}

let _waitingSeeded = false; // first coral_update only records who is already waiting

/** True when the operator is focused in this session's command input or terminal. */
function _operatorIsTypingIn(s) {
    const cur = state.currentSession;
    if (!cur || cur.type !== 'live' || !s.session_id || cur.session_id !== s.session_id) return false;
    const a = document.activeElement;
    return !!(a && (a.id === 'command-input' || (a.closest && a.closest('#xterm-container'))));
}

/** Test hook: forget the seed so a harness can simulate a fresh page load. */
export function _resetWaitingSeedForTests() { _waitingSeeded = false; state.prevWaitingState = {}; state.prevStateKey = {}; }

/** Apply one message from /ws/coral. Exported for tests (window._coralHandleWsMessage). */
/** A diff of changed, removed and removed-remote rows, merged into the list and handed on as a full update. */
function _mergeFeedDiff(data) {
    let sessions = state.liveSessions || [];

    // A diff that only ages agents (staleness_seconds) changes nothing the sidebar shows beyond the "Ns ago"
    // text, so it may skip the full sidebar render, but never for longer than DRIFT_RENDER_MAX_AGE_MS.
    data._skipSidebarRender = !data.removed?.length && !data.removed_remote?.length && !data.servers
        && isStalenessDrift(sessions, data.changed, _feedKey)
        && Date.now() - _lastSidebarRenderAt < DRIFT_RENDER_MAX_AGE_MS;

    // Apply changed sessions (update existing or add new)
    if (data.changed?.length) {
        // Index stable slots, not array offsets: inserting a restarted agent can shift
        // every following row. As with findIndex, the first matching identity wins.
        const byKey = new Map();
        const slots = sessions.map(row => {
            const key = _feedKey(row), slot = { row };
            if (!byKey.has(key)) byKey.set(key, slot);
            return slot;
        });
        for (const raw of data.changed) {
            // A field-level diff (#3281) marks a row that carries only what changed.
            const { _partial: partial, ...changed } = raw;
            const key = _feedKey(changed);
            const slot = byKey.get(key);
            if (slot) {
                // Omitted fields keep their previous value; explicit
                // values (including null) overwrite.
                slot.row = mergeSession(slot.row, changed);
            } else if (partial) {
                // Only part of a row this page no longer has: never shown half-built.
                // Reload the list instead; the next diff after it fits.
                _resyncLiveList();
            } else {
                // New session: taken as-is, in its place. The list is in the order the agents' places were taken (list_at, #4943): a
                // restarted agent has its predecessor's, a new agent or team the newest, so it goes before the first row with a later one.
                const at = changed.list_at, added = { row: changed };
                byKey.set(key, added);
                const next = at ? slots.findIndex(({ row }) => row.list_at && row.list_at > at) : -1;
                if (next >= 0) slots.splice(next, 0, added);
                else slots.push(added);
            }
        }
        sessions = slots.map(slot => slot.row);
    } else sessions = [...sessions];

    // Remove sessions that no longer exist
    if (data.removed) {
        const removedSet = new Set(data.removed);
        sessions = sessions.filter(s => sessionServer(s) !== 'local' || !removedSet.has(s.session_id || s.name));
    }
    // Rows gone from a remote server arrive as {server, key}.
    if (data.removed_remote) {
        const removedRemote = new Set(data.removed_remote.map(r => identityKey(r.server, r.key)));
        sessions = sessions.filter(s => !removedRemote.has(_feedKey(s)));
    }

    // Treat merged list as a full update for the rest of the handler
    data.type = "coral_update";
    if (!data.servers && state.servers && state.servers.length) data.servers = state.servers;
    data.sessions = sessions;
}

/** How long a Codex approval request may stand before it is alerted (#7420; 6 s: the reviewer was seen to take 1.7, 3.4 and 3.9 s, and the row clears about a second after it allows). Codex can have its own reviewer decide a command approval (approvals_reviewer = "auto_review"): the PermissionRequest hook
 * fires, the reviewer allows it about two seconds later and the tool runs, with no dialog and nobody to ask. Alerting at once made every such command a "needs your input" for the person. A request
 * that is still open after this long is shown; one the turn has moved past by then (the tool ran, the turn stopped) never is. */
export const CODEX_REVIEW_HOLD_MS = 6000;

/** Opens row s's chat in the Agents view. */
const openLive = s => importOnce('./sessions.js').then(m => m.selectLiveSession(s.name, s.agent_type, s.session_id, sessionServer(s)));

/** The needs-input toast, and the opt-in desktop alert, for row s. */
function _raiseNeedsInputAlert(s, id) {
    importOnce('./needs_input_alert.js').then(m => m.raiseNeedsInputAlert(s, id)).catch(() => {});
}

/** The opt-in desktop alert while this tab is in the background; names only. attention.js is read when the first alert is due, not at start (the start weight is guarded): the count it keeps is only ever needed from then on.
 *  Whether the tab is in the background is decided now, when the alert is raised: attention.js answers after it has loaded, and a tab that was visible at the reply and hidden by then must not count it (#10396). */
function noteHidden(kindOf, s, id, onClick) {
    if (document.hidden) importOnce('./attention.js').then(m => m.noteRow(kindOf(m), s, id, onClick)).catch(() => {});
}

/** An agent's turn just ended and it awaits its person: a count in the tab title and, when this browser wants them, a desktop alert; only while this tab is in the background (#10068). Names only. */
function _raiseReplyAlert(s, id) {
    noteHidden(m => m.KIND_REPLY, s, id, () => openLive(s));
}

/** A Codex row whose request is the agent's own approval request (its PermissionRequest hook), which Codex's reviewer may settle by itself. */
function _isCodexApprovalRequest(s) {
    return s.agent_type === 'codex' && s.waiting_kind === 'permission';
}

/** Alert for a Codex approval request once it has stood for CODEX_REVIEW_HOLD_MS: still the same request on the current row, or nothing. */
const _codexHolds = new Map();
function _holdCodexApprovalAlert(s, id) {
    clearTimeout(_codexHolds.get(id));
    const since = s.waiting_since || null;
    _codexHolds.set(id, setTimeout(() => {
        _codexHolds.delete(id);
        const now = (state.liveSessions || []).find(x => _feedKey(x) === id);
        if (now && needsInputAttention(now) && (now.waiting_since || null) === since) _raiseNeedsInputAlert(now, id);
    }, CODEX_REVIEW_HOLD_MS));
}

/** The agents that just started waiting for input get a toast and a desktop alert; the first snapshot only seeds who is waiting. */
function _toastNewlyWaiting(data) {
    // Detect sessions that just transitioned to "needs input"
    for (const s of data.sessions || []) {
        const id = _feedKey(s);
        const wasWaiting = state.prevWaitingState[id];
        const notifyEnabled = state.settings.notify_needs_input !== false;
        // Rising edge only. The first snapshot after load seeds the map
        // silently (no storm for agents that were already waiting), and the
        // agent the operator is typing into never toasts itself.
        if (notifyEnabled && _waitingSeeded && needsInputAttention(s) && !wasWaiting
            && popoutAllowsToastFor(s.session_id) && !_operatorIsTypingIn(s)) {
            if (_isCodexApprovalRequest(s)) _holdCodexApprovalAlert(s, id);
            else _raiseNeedsInputAlert(s, id);
        }
        // The turn that was working has ended and the agent awaits its person (a reply, or a failure to look at): the same gates as the needs-input alert.
        const stateKey = deriveSessionState(s);
        if (notifyEnabled && _waitingSeeded && state.prevStateKey[id] === 'working' && stateKey === 'your_turn'
            && popoutAllowsToastFor(s.session_id) && !_operatorIsTypingIn(s)) {
            _raiseReplyAlert(s, id);
        }
        state.prevStateKey[id] = stateKey;
        state.prevWaitingState[id] = needsInputAttention(s);
        if (!needsInputAttention(s)) { clearTimeout(_codexHolds.get(id)); _codexHolds.delete(id); }

        // Detect goal (summary) changes — disabled for now, needs design polish
        // const prevSummary = state.prevSummaryState && state.prevSummaryState[id];
        // if (s.summary && s.summary !== prevSummary) {
        //     const goalLabel = s.display_name || s.board_job_title || s.name;
        //     showToast(`${goalLabel}: ${s.summary}`);
        // }
        // if (!state.prevSummaryState) state.prevSummaryState = {};
        // state.prevSummaryState[id] = s.summary || null;
    }

    _waitingSeeded = true;
}

/** The merged list becomes the list, and the sidebar, banners and popout follow it. */
function _publishSessions(data) {
    // Fields a full update omits (commands, branch, repo_name, ...)
    // keep their previous value via the same generic merge.
    if (state.liveSessions && state.liveSessions.length) {
        const prevMap = {};
        for (const s of state.liveSessions) {
            prevMap[_feedKey(s)] = s;
        }
        data.sessions = data.sessions.map(s => mergeSession(prevMap[_feedKey(s)], s));
    }
    state.liveSessions = data.sessions;
    syncSigninLine(); // the sign-in line is about Claude agents: it follows the list (#6407)
    updateInboxTab(); // the waiting number follows the list (#4718)
    syncUnreachableBanner(); // the selected agent's server went away or came back (#3151)
    syncAutoAcceptHeader(); // the selected agent's AUTO chip follows the feed (#3182)
    pruneTerminalGone(data.sessions); // asleep, ended or restarted: their own state takes over (#3218)
    syncTerminalGoneHeader();
    noteAutoAcceptPauses(data.sessions); // Coral stopped someone's auto-accept: say so once
    if (!data._skipSidebarRender) {
        _lastSidebarRenderAt = Date.now();
        scheduleLiveSessionsRender(); // a burst of feed messages renders once per frame (#3121)
    }
    if (isPopout()) popoutHandleSessionsTick(data.sessions);
}

/** The notifications and running jobs a full update carries. */
function _pushFeedNotifications(data) {
    // Show notifications pushed via POST /api/notifications
    if (data.notifications) {
        for (const n of data.notifications) {
            if (n.type === 'alert') {
                showAlertNotification(n.title, n.message, n.level, n.link || null);
            } else {
                showWorkflowNotification(n.title, n.message, n.level);
            }
        }
    }

    // Update Jobs sidebar
    if (data.active_runs) {
        renderLiveJobs(data.active_runs);
    }
}

/** The agent being viewed: its header, status, branch, model and sleeping view follow the feed. */
let _viewedAge, _viewedRowSig = ''; // the open agent's last feed row, serialized (task #25540)
function _syncViewedSession(data) {
    // Update status/summary/branch if we're viewing a live session
    if (state.currentSession && state.currentSession.type === "live") {
        const sid = state.currentSession.session_id;
        // Try matching by session_id first, then fall back to name
        let s = sid
            ? data.sessions.find(s => s.session_id === sid && sessionServer(s) === sessionServer(state.currentSession))
            : null;
        if (!s && !isPopout()) {
            // Dashboard only: a restarted agent may briefly be matchable by name.
            // Popout mode is exact-id only and never retargets.
            const curSrv = sessionServer(state.currentSession);
            s = data.sessions.find(s => s.name === state.currentSession.name && sessionServer(s) === curSrv);
        }
        if (s) {
            // Task #25540: the open agent's row moved (its state, summary, files, a wait): the capture poll's slow beat goes back to 3 s (capture.js).
            const sig = JSON.stringify({ ...s, staleness_seconds: 0, display_activity_hint_at: 0, not_started: false, starting: false }); // not the clocks (including 25 s/15 min silence flips)
            // Its age dropping counts as moving too: it has written (#27521).
            if (_viewedAge > (_viewedAge = s.staleness_seconds) || sig !== _viewedRowSig) { if (_viewedRowSig) document.dispatchEvent(new CustomEvent('coral:agent-feed-moved')); _viewedRowSig = sig; }
            // Keep state in sync with backend (handles restarts
            // where session_id or name may change).
            // Only update session_id if we matched by session_id (not
            // by name fallback), to avoid switching to the wrong
            // session when multiple sessions share the same directory.
            const matchedById = sid && s.session_id === sid;
            if (matchedById && s.name !== state.currentSession.name) {
                state.currentSession.name = s.name;
            }
            if (matchedById && s.tmux_session) state.currentSession.tmux_session = s.tmux_session;
            let adoptedReplacement = false;
            if (!matchedById && !isPopout() && s.session_id && s.session_id !== state.currentSession.session_id) {
                // Matched by name only — adopt new session_id
                // (only safe when there's a single session with this name)
                const sameNameCount = data.sessions.filter(x => x.name === state.currentSession.name && sessionServer(x) === sessionServer(state.currentSession)).length;
                if (sameNameCount === 1) {
                    const prevSid = state.currentSession.session_id;
                    state.currentSession.session_id = s.session_id;
                    if (s.tmux_session) state.currentSession.tmux_session = s.tmux_session;
                    if (s.agent_type) state.currentSession.agent_type = s.agent_type;
                    // External restart (CLI / another tab): re-select below so ownership and Terminal WS
                    // follow the replacement session. Dashboard-initiated restarts own their own flow (#28382).
                    adoptedReplacement = !isRestarting(prevSid) && !isRestarting(s.session_id);
                }
            }
            // Keep all identity inputs in sync so the header and command
            // placeholder resolve the same name as the sidebar. `s` is
            // already merged onto the previous snapshot, so omitted
            // fields are preserved and explicit values win.
            const subId = state.currentSession.board_subscriber_id;
            state.currentSession.board_subscriber_id = s.board_subscriber_id || null;
            if (subId !== state.currentSession.board_subscriber_id) document.dispatchEvent(new CustomEvent('coral:subscriber'));
            state.currentSession.board_is_orchestrator = s.board_is_orchestrator ?? null;
            state.currentSession.display_name = s.display_name || null;
            state.currentSession.auto_name = s.auto_name || null;
            state.currentSession.summary = s.summary || null;
            state.currentSession.first_prompt = s.first_prompt || '';
            // The model and level it runs now (a switch from the chip changes them): the Restart form starts from these, so a restart does not put back what the agent ran when it was chosen (#5070).
            state.currentSession.model = s.model || '';
            state.currentSession.thinking = s.thinking || '';
            state.currentSession.thinking_actual = s.thinking_actual || '';
            const headerName = resolveSessionIdentity(s);
            const nameEl = document.getElementById("session-name");
            setText(nameEl, headerName);
            const termLabel = document.getElementById("terminal-header-label");
            setText(termLabel, formatTerminalLabel(headerName, s.session_id));
            const cmdInput = document.getElementById("command-input");
            if (cmdInput) {
                const starting = agentIsStarting(s), ph = starting ? startingPlaceholder(headerName) : commandPlaceholder(headerName, s.agent_type);
                setCommandPlaceholder(cmdInput, ph); syncSendStarting(starting); // view only and asleep keep their words (#5856)
            }
            updateHeaderContext(s);
            updateSessionStatus(s.status);
            updateSessionSummary(s.summary, s.summary_at);
            updateSessionBranch(s.branch, s.repo_name, s.git_state, s.commit_short);
            updateSessionFolder(s.current_directory || s.working_directory || "", s.own_worktree);
            updateSessionModel(s);
            updateModelChip(s, sessionServer(s));
            updateWaitingIndicator(s);
            refreshNeedsInputCard();
            updateChangedFileCount(s.changed_file_count || 0);
            followChangedFiles(s); // the Files list follows a reply that ends and a count that moves (#10268)
            // Update terminal header status dot
            const termDot = document.getElementById('terminal-status-dot');
            applyTerminalDot(termDot, s);
            popoutUpdateFromSession(s);
            // The agent went to sleep or woke up elsewhere (sidebar, team
            // wake): select it again so the terminal attaches or the
            // history takes over. The popout follows its own lifecycle.
            if (!isPopout()) {
                if ((adoptedReplacement && agentViewVisible()) || !!s.sleeping !== !!state.currentSession.sleeping) {
                    if (!isPhoneLayout() || document.body.classList.contains('live-session-active')) openLive(state.currentSession); // a phone re-selects only while the chat is the screen shown: a team Wake from its list does not open it (#17243); an external restart re-selects only while the agent view is on screen (#28434)
                } else if (s.sleeping) {
                    // The placeholder above was the awake one; archived may have changed.
                    applySleepingView(true, { archived: !!s.archived });
                }
            }
        }
    }
}

export function handleCoralMessage(data) {
    if (data.inbox_rev) { state.inboxRev = data.inbox_rev; state.onInboxRev?.(); } // the Needs you lists' signatures, all of them (task #24634, review_counts.js)
    if (data.board_msgs_rev) { state.boardMsgsRev = data.board_msgs_rev; state.onBoardMsgsRev?.(); state.onTeamMsgsRev?.(); } // each board's message counter: an open Board panel or team page reads when its board's moved (tasks #25540, #27468)
    publishArtifactsRev(data.artifacts_rev, data.type === 'coral_update');
    // This machine's health (#3444, #3446): before a diff is merged into a full update below.
    applyMachineHealth(data);
    if (data.goals_brief) publishGoalsBrief(data.goals_brief); // a board's goals changed: the Goals view reads them again (#7223)
    {
        // Handle diff updates: merge changed/removed into existing session list
        if (data.type === "coral_diff") {
            _mergeFeedDiff(data);
        }

        if (data.type === "coral_update") {
            // Per-server status ([{id,label,status}]) is only sent when remotes exist.
            const inventory = withShares(state.hub && Array.isArray(data.servers) ? data.servers : [], data.sessions);
            applyWsServers(inventory.servers);
            data.sessions = inventory.sessions;
            _noteServersChanged();
            updateServersTabVisibility();
            _toastNewlyWaiting(data);

            _publishSessions(data);

            _pushFeedNotifications(data);

            _syncViewedSession(data);
        }
    }
}

// A stalled socket must not leave an old activity hint hiding attention.
document.addEventListener('coral:display-hint-expired', () => {
    const data = { sessions: state.liveSessions || [] };
    _toastNewlyWaiting(data);
    _publishSessions(data);
    _syncViewedSession(data);
});
