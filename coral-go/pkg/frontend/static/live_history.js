import { responseUpdateError } from './server_base.js';
import { importOnce } from './import_once.js';
/* Live history controller: polling, page cursors, cancellation, kept pages and reset. Moved from live_chat.js (#8353). */

import { state } from './state.js';
import { platform } from './platform/detect.js';
import { agentViewVisible } from './agent_view.js';
import { serverFetch, sessionServer, isCloud } from './server_base.js';
import { pollEvery, isPaused, afterPause, isBusyStatus, busyRetryingText } from './overload.js';
import { backoffTicker } from './poll_backoff.js';
import { rollUpGroups } from './chat_content.js';
import { CHAT_TRIM, FIRST_PAGE } from './chat_page.js';
import { INTERRUPT_RE, noteAgentActivity, noteInterrupt, rememberUserMessage } from './pending_messages.js';
import { renderMessage, renderMessagesChunked } from './chat_messages.js';
import { freshKeptPage, keepFirstPage, keepMore, keptPages } from './chat_kept_pages.js';
import { noteUnseenChat, syncJumpToLatest } from './chat_jump_latest.js';
import { noteReplyText, forgetReplies } from './chat_announce.js';
import { chatParams, _fetchHistoryPage } from './live_history_fetch.js';
import { noteIndexes, stitchPages, _noteReplyState, _syncAfterHistory } from './live_history_render.js';

let historyPollInterval = null;
let historyMessageCount = 0;
let historyStart = 0;       // absolute index of the oldest rendered message (keyset cursor)
let historyHasMore = false;  // whether older messages exist
let initialLoadDone = false; // whether the initial full load has completed
let frozenFor = '';          // the session id whose chat already took over from an earlier session's (a restart the feed told us of first)
let shownFor = '';           // the session id whose messages the chat shows: a different id for the same agent is a restart (#10297)
let loadingMore = false;     // an older page is being fetched
let catchUpAfterHidden = false; // rows arriving on the first poll after returning from another screen skip #27265's tall-reply stop (#28008)
let needsCatchUpRefresh = false; // a return happened while a poll was already in flight (#28008)


// Messages per page. Tool calls and results each count as one and are folded
// away in the chat, so a page covers fewer turns than its size suggests. The
// first page is small so a switch paints quickly (the payload crosses the hub
// leg); older pages load as the reader scrolls toward the top. 30 messages fill
// the view and are about a third of the 100 it was (#3723: 22 to 61 KB against
// 68 to 170 KB on 100 MB transcripts).
const OLDER_PAGE = 200;
// Pages carry at most CHAT_TRIM bytes of each long tool field (an output, a
// written file, an edit): they are folded away, and a card loads its message in
// full when opened (loadTrimmedCard).
// Bumped on reset so responses for a previous session are dropped, and used to
// keep a single refresh in flight: overlapping initial loads would otherwise
// both render the full history.
export let historyGeneration = 0;
let keptRenderGeneration = -1; // the generation whose kept page is being built (refreshLiveHistory)
let refreshInFlight = -1;
let activeChatAbortController = null;
let activeLoadMoreAbortController = null;
// Cached and fresh pages carry the same delivery receipts. Replaying the kept
// page must settle pending bubbles before a delta-only poll with no new rows.
function noteHistoryReceipts(sessionId, messages) {
    for (const msg of messages) {
        if (msg.type === "user" && INTERRUPT_RE.test(String(msg.content || "").trim())) noteInterrupt(sessionId, msg);
        else if (msg.type === "user") rememberUserMessage(sessionId, msg);
        else noteAgentActivity(sessionId, msg);
    }
}

/** Shows the kept page of an agent seen a moment ago (built off screen in slices). True when the agent was switched while it was built: the refresh ends. */
async function _showKeptPage(session, container, kept) {
    // Built off screen in slices; a poll that comes while it builds returns at once (keptRenderGeneration).
    const generation = historyGeneration;

    keptRenderGeneration = generation;
    const built = document.createElement("div");
    let rebuilt = false;
    try {
        rebuilt = await renderMessagesChunked(kept.messages, built, session.agent_type, () => generation === historyGeneration);
    } catch (e) {
        // A failed build must not leave the chat blank or the guard set: forget the kept page, and the first page is
        // loaded below as for an agent not seen before.
        console.error("[coral] the kept chat page could not be rebuilt", e);
        keptPages.delete(session.session_id);
    } finally {
        if (!rebuilt && keptRenderGeneration === generation) keptRenderGeneration = -1;
    }
    if (generation !== historyGeneration) return true; // the agent was switched while it built
    if (rebuilt) {
        noteHistoryReceipts(session.session_id, kept.messages);
        clearMessages(container);
        while (built.firstChild) container.appendChild(built.firstChild);
        historyHasMore = kept.start > 0;
        historyStart = kept.start;
        historyMessageCount = kept.total;
        _updateLoadMoreButton(container);
        initialLoadDone = true;
        shownFor = session.session_id;
        if (state.autoScroll) container.scrollTop = container.scrollHeight;
    }
    return false;
}

/** What to ask for: the first page, or only what came after the last message held. */
function _historyParams(session, first = !initialLoadDone) {
    const params = chatParams(session);

    if (first) {
        // First load: fetch most recent messages with pagination
        params.set("after", "0");
        params.set("limit", String(FIRST_PAGE));
        params.set("offset", "0");
        params.set("trim", String(CHAT_TRIM));
    } else {
        // Subsequent polls: only fetch new messages
        params.set("after", historyMessageCount);
    }
    return params;
}

/** The messages of the reply: the first page, or the new ones at the bottom, and what each says about the agent. */
function _renderHistoryReply(container, session, data) {
    if (data.messages && data.messages.length > 0) {
        if (!initialLoadDone) {
            clearMessages(container);
            noteIndexes(data.messages, data.start);
            // Initial load — render all and add "Load More" button if needed
            for (const msg of data.messages) {
                renderMessage(msg, container, session.agent_type);
            }
            historyHasMore = data.has_more || false;
            historyStart = data.start;
            _updateLoadMoreButton(container);
            initialLoadDone = true;
            shownFor = session.session_id;
            keepFirstPage(session.session_id, data.messages, data.total, historyStart);
        } else {
            // Poll — append new messages at the bottom.
            noteUnseenChat(data.messages); // read higher up: counted on the jump-to-latest button
            for (const msg of data.messages) {
                renderMessage(msg, container, session.agent_type);
                if (msg.type === "assistant") noteReplyText(session, msg); // said once when the turn ends (chat_announce.js)
            }
            keepMore(session.session_id, data.messages, data.total);
        }
        noteHistoryReceipts(session.session_id, data.messages);
        historyMessageCount = data.total;
    } else if (!initialLoadDone) {
        clearMessages(container);
        historyHasMore = false;
        initialLoadDone = true;
        shownFor = session.session_id;
        _updateLoadMoreButton(container);
    }
}

/** The first load failed: say so, with Retry. */
function _showHistoryError(container, update) {
    container.innerHTML = `<div class="chat-load-error" role="alert">
                <span class="chat-error-message">Could not load this conversation. Reload the page to try again.</span>
                <button type="button" class="btn btn-small chat-retry-btn">Retry</button>
            </div>`;
    if (update) container.querySelector('.chat-error-message').textContent = update;
    const retryBtn = container.querySelector('.chat-retry-btn');
    if (retryBtn) {
        retryBtn.onclick = () => {
            setMessagesHtml(container, '<div class="loading-indicator" role="status">Loading conversation…</div>');
            refreshInFlight = -1;
            refreshLiveHistory();
        };
    }
}

// Rewind in the same session. Leave the current DOM (and the poll cursor) intact on
// fetch failure. Rebuild only the window the reader had loaded, in bounded pages.
async function rebuildHistory(container, session, server, ctrl, generation) {
    const wanted = () => generation === historyGeneration && !ctrl.signal.aborted && state.currentSession?.session_id === session.session_id;
    const params = _historyParams(session, true);
    const pages = [];
    let latest, start, more;
    do {
        const resp = await _fetchHistoryPage(session, params, server, ctrl, true);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const page = await resp.json();
        if (!wanted()) return;
        if (!latest) latest = page;
        else if (page.start >= start || page.total < latest.total) return; // another rewind; retry on the next poll
        pages.push(page.messages || []);
        start = page.start || 0;
        more = page.has_more && start > 0;
        params.delete('after');
        params.delete('offset');
        params.set('before', String(start));
        params.set('limit', String(OLDER_PAGE));
    } while (more && !state.autoScroll && latest.total - start < historyMessageCount - historyStart);

    const messages = pages.reverse().flat();
    noteIndexes(messages, start);
    const built = document.createElement('div');
    if (!await renderMessagesChunked(messages, built, session.agent_type, wanted) || !wanted()) return;

    // Read the position at swap time, so scrolling during the request wins. If
    // the anchor itself was removed, prefer the next row over an equally near previous one.
    const old = [...container.querySelectorAll(':scope > .chat-bubble[data-msg-key]')];
    const top = container.getBoundingClientRect().top;
    const index = state.autoScroll ? -1 : old.findIndex(el => el.offsetHeight && el.getBoundingClientRect().bottom > top);
    const off = index < 0 ? 0 : old[index].getBoundingClientRect().top - top;
    const gap = container.scrollHeight - container.scrollTop;
    const rows = new Map([...built.querySelectorAll(':scope > .chat-bubble[data-msg-key]')].map(el => [el.dataset.msgKey, el]));
    let el;
    for (let n = 0; index >= 0 && !el && n < old.length; n++) {
        el = rows.get(old[index + n]?.dataset.msgKey) || rows.get(old[index - n]?.dataset.msgKey);
    }

    activeLoadMoreAbortController?.abort();
    _noteReplyState(session, latest);
    sentinelObserver?.disconnect();
    clearMessages(container);
    while (built.firstChild) container.appendChild(built.firstChild);
    historyStart = start;
    historyHasMore = more;
    historyMessageCount = latest.total;
    _updateLoadMoreButton(container);
    keepFirstPage(session.session_id, latest.messages || [], latest.total, latest.start || 0);
    noteHistoryReceipts(session.session_id, latest.messages || []);
    _syncAfterHistory(container, session, latest);
    if (!state.autoScroll) {
        keepAnchor(container, el && { el, off }, () => container.scrollHeight - gap);
        syncJumpToLatest();
    }
}

// Return callers share completion with the poll already reading this generation.
// Otherwise the return indicator disappears while that slow read is still pending.
let sharedRefresh = null;
export function refreshLiveHistory() {
    if (sharedRefresh?.generation === historyGeneration) return sharedRefresh.promise;
    const entry = { generation: historyGeneration };
    entry.promise = refreshHistory().finally(() => {
        if (sharedRefresh === entry) sharedRefresh = null;
        if (needsCatchUpRefresh && entry.generation === historyGeneration && agentViewVisible()) {
            needsCatchUpRefresh = false;
            return refreshLiveHistory();
        }
    });
    sharedRefresh = entry;
    return entry.promise;
}
async function refreshHistory() {
    if (!state.currentSession || state.currentSession.type !== "live") return;
    if (!platform.isNative && document.hidden) return;

    const session = state.currentSession;
    if (!session.session_id) return;

    const container = document.getElementById("live-history-messages");
    if (!container) return;

    // The status line under the chat comes with the first page, not after it: arriving later it made the chat 44 px shorter once it was drawn (task #26640)
    if (!initialLoadDone) importOnce("./chat_status_bar.js").then(m => m.syncStatusBar(container, session)).catch(() => {});

    // An agent seen in the last few minutes: its kept page shows at once, and only what came after is asked for
    // below (a poll from the page's end), not the first page again (#3726).
    if (!initialLoadDone && keptRenderGeneration !== historyGeneration) {
        const kept = freshKeptPage(session.session_id);
        if (kept && await _showKeptPage(session, container, kept)) return;
    }

    // Show loading indicator on first load
    if (!initialLoadDone && !container.querySelector('.loading-indicator') && !container.querySelector('.chat-load-error') && !container.querySelector(':scope > :not(.chat-earlier)')) {
        setMessagesHtml(container, '<div class="loading-indicator" role="status">Loading conversation…</div>');
    }

    const params = _historyParams(session);

    if (refreshInFlight === historyGeneration) return;
    const generation = historyGeneration;
    const server = sessionServer(session);
    // The first load during a pause (#3430): the server would refuse it as busy. Say so, and load
    // the moment the pause ends rather than a poll later.
    if (!initialLoadDone && isPaused(server === 'local' ? '' : server)) {
        _showHistoryBusy(container, null, server, generation);
        return;
    }
    refreshInFlight = generation;

    if (activeChatAbortController) {
        activeChatAbortController.abort();
    }
    const abortCtrl = new AbortController();
    activeChatAbortController = abortCtrl;

    try {
        const resp = await _fetchHistoryPage(session, params, server, abortCtrl, initialLoadDone);
        if (generation !== historyGeneration) return;

        // The first load refused as busy (#3430): not an error. Show that it is retrying, and retry
        // once the pause the answer started has run out.
        if (!resp.ok && !initialLoadDone && isBusyStatus(resp.status)) {
            _showHistoryBusy(container, resp, server, generation);
            return;
        }

        if (!resp.ok) {
            if (resp.status === 409) {
                const update = await responseUpdateError(resp, server);
                if (generation !== historyGeneration) return;
                if (update) throw update;
            }
            let errorText = `HTTP ${resp.status}`;
            try {
                const errData = await resp.json();
                if (errData && errData.error) errorText = errData.error;
            } catch (_) {}
            throw new Error(errorText);
        }

        let data;
        try {
            data = await resp.json();
            await importOnce('./chat_team_instructions.js');
        } catch (err) {
            // A reply that isn't JSON says so, rather than only a parser's position (#3694).
            throw new Error(`the reply from the server could not be read: ${err.message}`);
        }
        if (generation !== historyGeneration) return;

        if (initialLoadDone && shownFor && shownFor !== session.session_id) {
            // A restart belongs to another transcript. Keep the previous conversation above it.
            keptPages.delete(session.session_id);
            freezeEarlier(container);
            frozenFor = session.session_id;
            shownFor = '';
            historyMessageCount = 0;
            historyStart = 0;
            historyHasMore = false;
            initialLoadDone = false;
            setTimeout(refreshLiveHistory, 0); // after this refresh has ended
            return;
        }

        if (initialLoadDone && data.total < historyMessageCount) {
            await rebuildHistory(container, session, server, abortCtrl, generation);
            return;
        }

        _noteReplyState(session, data);

        const catchingUp = catchUpAfterHidden;
        if (catchingUp && agentViewVisible()) catchUpAfterHidden = false;
        _renderHistoryReply(container, session, data);
        if (catchingUp) {
            // Rows that arrived while the chat was hidden skip #27265's tall-reply stop (#28008).
            for (const x of container.children) { x._tallSeen = true; x._tallDone = true; }
        }
        _syncAfterHistory(container, session, data);
    } catch (e) {
        if (e.name === 'AbortError') {
            return;
        }
        console.error("Failed to refresh live history:", e);
        if (generation === historyGeneration && !initialLoadDone) {
            _showHistoryError(container, e.code === 'coral_too_old' ? e.message : '');
        }
    } finally {
        if (activeChatAbortController === abortCtrl) {
            activeChatAbortController = null;
        }
        if (refreshInFlight === generation) {
            refreshInFlight = -1;
        }
    }
}

// A first history load refused as busy, or due during a pause: "Loading… (Coral Hub busy,
// retrying)" in place of the loading line, and the load again as soon as the pause is over, for
// the same agent only. One retry is queued at a time; the 1 s poll covers it too.
let _historyBusyRetry = null;
function _showHistoryBusy(container, resp, server, generation) {
    let el = container.querySelector(':scope > .loading-indicator');
    if (!el) {
        setMessagesHtml(container, '<div class="loading-indicator"></div>');
        el = container.querySelector(':scope > .loading-indicator');
    }
    el.classList.add('chat-history-busy');
    el.setAttribute('role', 'status');
    el.textContent = busyRetryingText(resp, { machine: server, hub: isCloud() });
    if (_historyBusyRetry) clearTimeout(_historyBusyRetry);
    _historyBusyRetry = afterPause(() => {
        _historyBusyRetry = null;
        if (generation === historyGeneration && !initialLoadDone) refreshLiveHistory();
    }, server);
}

/** Load older messages (prepend above current messages). */
/** True while older transcript pages remain unloaded (used by find-in-chat). */
export function chatHasOlder() { return historyHasMore; }

/** The button at the top of the chat says it is loading while an older page is fetched (#10050: after a reload the history fills in from the top and nothing said so), and has its words back after. */
function sayLoadingEarlier(on) {
    const btn = document.querySelector("#live-history-messages > .load-more-btn");
    if (!btn) return;
    const text = on ? "Loading earlier messages\u2026" : "Load older messages";
    if (btn.textContent !== text) btn.textContent = text;
    if (on) btn.setAttribute("aria-busy", "true"); else btn.removeAttribute("aria-busy");
}

export async function loadMoreHistory() {
    if (!state.currentSession || !historyHasMore || loadingMore) return;
    loadingMore = true;
    const generation = historyGeneration;
    let ok = false;
    sayLoadingEarlier(true);
    try {
        ok = await _loadMoreHistory(generation);
    } finally {
        if (generation === historyGeneration) loadingMore = false;
        sayLoadingEarlier(false);
    }
    // A page shorter than the view leaves the sentinel in sight, and the
    // observer only reports changes: keep loading while it is still within
    // reach. Measured, because the observer's entry for the prepend has not
    // been delivered yet.
    if (ok && generation === historyGeneration && historyHasMore && sentinelInReach()) {
        loadMoreHistory();
    }
    // Re-arm the observer: observe() reports the current state, so a reader
    // who left and came back to the top while the page loaded is not stuck.
    if (ok && generation === historyGeneration && sentinelObserver) {
        const btn = document.querySelector("#live-history-messages > .load-more-btn");
        if (btn) {
            sentinelObserver.unobserve(btn);
            sentinelObserver.observe(btn);
        }
    }
}

function sentinelInReach() {
    const container = document.getElementById("live-history-messages");
    const btn = container && container.querySelector(":scope > .load-more-btn");
    if (!btn || !container.clientHeight) return false;
    return btn.getBoundingClientRect().bottom >= container.getBoundingClientRect().top - AUTO_LOAD_PX;
}

/** Save for Later's jump (#4510): page up until the message with this key (whose index in the transcript is index) is on screen, then show it:
 *  open the steps it sits in, scroll it to the middle, mark it and give it the focus. Resolves false when it is not there. */
export async function jumpToLiveMessage(key, index) {
    const container = document.getElementById("live-history-messages");
    if (!container) return false;
    const find = () => container.querySelector(`[data-msg-key="${CSS.escape(key)}"]`);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    for (let i = 0; i < 80 && !(initialLoadDone && container.querySelector("[data-msg-key]")); i++) await pause(100); // the agent's newest page first
    for (let guard = 0; guard < 400 && !find() && historyHasMore && historyStart > index; guard++) {
        if (loadingMore) { await pause(50); continue; }
        const generation = historyGeneration;
        loadingMore = true;
        try {
            if (!(await _loadMoreHistory(generation))) break;
        } finally {
            if (generation === historyGeneration) loadingMore = false;
        }
    }
    const target = find();
    if (!target) return false;
    for (let d = target.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) d.open = true;
    for (const old of container.querySelectorAll(".chat-search-target")) old.classList.remove("chat-search-target");
    target.classList.add("chat-search-target");
    target.scrollIntoView({ block: "center" });
    target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
    return true;
}

async function _loadMoreHistory(generation) {

    const session = state.currentSession;
    const container = document.getElementById("live-history-messages");
    if (!container) return;

    const params = chatParams(session);
    // Pagination is anchored by the cursor; omit an explicit after=0 so
    // providers and test harnesses can distinguish load-more from initial load.
    // before= is the oldest rendered message's absolute index, so messages
    // appended since the first page do not shift the window.
    params.set("limit", String(OLDER_PAGE));
    params.set("trim", String(CHAT_TRIM));
    params.set("before", String(historyStart));
    const server = sessionServer(session);

    if (activeLoadMoreAbortController) {
        activeLoadMoreAbortController.abort();
    }
    const abortCtrl = new AbortController();
    activeLoadMoreAbortController = abortCtrl;

    try {
        const url = () => `/api/sessions/live/${encodeURIComponent(session.name)}/chat?${params}`;
        const resp = await serverFetch(server, url(), { signal: abortCtrl.signal });
        if (generation !== historyGeneration) return; // switched agents meanwhile
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (generation !== historyGeneration) return;

        if (data.messages && data.messages.length > 0) {
            const temp = document.createElement("div");
            noteIndexes(data.messages, data.start);
            const wanted = () => generation === historyGeneration && !abortCtrl.signal.aborted;
            if (!await renderMessagesChunked(data.messages, temp, session.agent_type, wanted) || !wanted()) return;

            // Preserve scroll position: measure just before inserting
            const prevScrollHeight = container.scrollHeight;
            const prevScrollTop = container.scrollTop;
            const anchor = readingAnchor(container);

            // Find the insertion point (after the Load More button)
            const loadMoreBtn = container.querySelector(".load-more-btn");
            const refNode = loadMoreBtn ? loadMoreBtn.nextSibling : messagesStart(container);

            const lastOlder = temp.lastElementChild;
            while (temp.firstChild) {
                container.insertBefore(temp.firstChild, refNode);
            }
            stitchPages(lastOlder);
            rollUpGroups(container);

            historyStart = data.start;
            historyHasMore = (data.has_more || false) && historyStart > 0;
            _updateLoadMoreButton(container);

            // Restore scroll position so the view doesn't jump: the message being read stays where it was, after the stitch, the roll-up and the button going (task #26640)
            keepAnchor(container, anchor, () => prevScrollTop + (container.scrollHeight - prevScrollHeight));
        } else {
            historyHasMore = false;
            const anchor = readingAnchor(container);
            _updateLoadMoreButton(container);
            keepAnchor(container, anchor, () => container.scrollTop);
        }
        return true;
    } catch (e) {
        if (e.name === 'AbortError') return false;
        console.error("Failed to load more history:", e);
        return false;
    } finally {
        if (activeLoadMoreAbortController === abortCtrl) {
            activeLoadMoreAbortController = null;
        }
    }
}

// The button at the top of the chat is also the autoload sentinel: when it
// comes within AUTO_LOAD_PX of the visible area, the next older page loads.
// The button stays for find-in-chat and for when a load failed.
const AUTO_LOAD_PX = 200;
let sentinelObserver = null;

function observeSentinel(container, btn) {
    if (typeof IntersectionObserver === "undefined") return;
    if (sentinelObserver && sentinelObserver.root !== container) {
        sentinelObserver.disconnect();
        sentinelObserver = null;
    }
    if (!sentinelObserver) {
        sentinelObserver = new IntersectionObserver((entries) => {
            for (const e of entries) {
                if (e.isIntersecting && historyHasMore && initialLoadDone) loadMoreHistory();
            }
        }, { root: container, rootMargin: `${AUTO_LOAD_PX}px 0px 0px 0px` });
    }
    sentinelObserver.observe(btn);
}

/** The first message on screen and how far its top is from the chat's top. Not a step group: the stitch at a page seam and the roll-up can fold or hide one. */
function readingAnchor(container) {
    const top = container.getBoundingClientRect().top;
    for (const el of container.children) {
        if (el.matches(".work-group, .work-rollup, .load-more-btn")) continue;
        const r = el.getBoundingClientRect();
        if (r.height && r.bottom > top) return { el, off: r.top - top };
    }
    return null;
}

/** Put the anchor back at its offset, whatever moved above it (older messages, the Load button, the browser's own anchoring); else the fallback's scrollTop. */
function keepAnchor(container, a, fallback) {
    if (a && a.el.isConnected && a.el.getClientRects().length) container.scrollTop += a.el.getBoundingClientRect().top - container.getBoundingClientRect().top - a.off;
    else container.scrollTop = fallback();
}

function _updateLoadMoreButton(container) {
    let btn = container.querySelector(".load-more-btn");
    if (historyHasMore) {
        if (!btn) {
            btn = document.createElement("button");
            btn.className = "btn load-more-btn chat-history-sentinel";
            btn.textContent = "Load older messages";
            btn.onclick = loadMoreHistory;
            container.insertBefore(btn, messagesStart(container));
            observeSentinel(container, btn);
        }
    } else if (btn) {
        if (sentinelObserver) sentinelObserver.unobserve(btn);
        btn.remove();
    }
}

// Returns the first load, so a caller can hold slower work (the git/file
// queries) until the transcript is in. The browser allows only a handful of
// connections per origin, and on a big repo those queries are seconds long.
export function startLiveHistoryPoll() {
    stopLiveHistoryPoll();
    const firstLoad = refreshLiveHistory();
    // The chat is read every second while it changes and less and less often while it does not (poll_backoff.js: 1 s, then up to 10 s); a key press, a click, the window or the agent page coming back puts it
    // back to every second (#9101: 49 requests in 30 s for one open agent that was saying nothing).
    const ticker = backoffTicker(document, async () => { const before = historyMessageCount; await refreshLiveHistory(); return historyMessageCount !== before || document.getElementById("live-history-messages")?.dataset.turn; }); // every second while the agent works (#27521); data-turn is on the chat itself, read by id: a lookup over the page each tick landed inside a typing run (#28180)
    historyPollInterval = pollEvery(ticker.tick, 1000, { machine: () => state.currentSession && sessionServer(state.currentSession), agentView: true });
    // Catch up immediately on returning to the open agent's chat (#28008).
    const onHidden = () => { catchUpAfterHidden = true; };
    const onShown = () => {
        if (!initialLoadDone) return;
        if (refreshInFlight === historyGeneration) { needsCatchUpRefresh = true; return; }
        refreshLiveHistory();
    };
    document.addEventListener('coral:agent-view-hidden', onHidden);
    document.addEventListener('coral:agent-view-shown', onShown);
    stopWake = () => {
        ticker.stop();
        document.removeEventListener('coral:agent-view-hidden', onHidden);
        document.removeEventListener('coral:agent-view-shown', onShown);
        stopWake = null;
    };
    return firstLoad;
}
let stopWake = null;

export function stopLiveHistoryPoll() {
    if (stopWake) stopWake();
    catchUpAfterHidden = false;
    needsCatchUpRefresh = false;
    if (historyPollInterval) {
        clearInterval(historyPollInterval);
        historyPollInterval = null;
    }
    if (activeChatAbortController) {
        activeChatAbortController.abort();
        activeChatAbortController = null;
    }
}

/** The first node of the current session's messages: the earlier conversation of a restarted agent (#10297) stays above it. */
function messagesStart(container) {
    const earlier = container.querySelector(':scope > .chat-earlier');
    return earlier ? earlier.nextSibling : container.firstChild;
}

/** Replaces the current session's messages with a note (a spinner), leaving an earlier session's conversation above it. */
function setMessagesHtml(container, html) {
    clearMessages(container);
    container.insertAdjacentHTML('beforeend', html);
}

/** Empties the current session's messages and leaves what an earlier session of this agent said. */
function clearMessages(container) {
    for (const n of [...container.childNodes]) if (!(n.classList && n.classList.contains('chat-earlier'))) n.remove();
}

/** A restart gives the agent a new transcript: what the chat showed stays above, as a quiet block with a line saying so, and is never reloaded or matched against the new messages. */
function freezeEarlier(container) {
    let earlier = container.querySelector(':scope > .chat-earlier');
    const old = [...container.childNodes].filter(n => n !== earlier && !(n.classList && (n.classList.contains('load-more-btn') || n.classList.contains('loading-indicator') || n.classList.contains('chat-load-error'))));
    if (!old.length && !earlier) return;
    if (!earlier) { earlier = document.createElement('div'); earlier.className = 'chat-earlier'; earlier.setAttribute('role', 'group'); earlier.setAttribute('aria-label', 'Earlier conversation'); }
    for (const n of old) {
        if (n.nodeType === 1) { n.removeAttribute('data-msg-key'); n.querySelectorAll('[data-msg-key]').forEach(e => e.removeAttribute('data-msg-key')); }
        earlier.appendChild(n);
    }
    earlier.insertAdjacentHTML('beforeend', '<div class="chat-earlier-line">New conversation: context cleared, instructions sent again</div>');
    clearMessages(container);
    container.prepend(earlier);
}

// Reset transcript state when the selected live session changes. A restart
// keeps the same pane but allocates a new Coral session ID; callers can ask us
// to resume an already-running poll so the new transcript is loaded from zero.
export function resetLiveHistory({ resume = false, keepEarlier = false, forSession = '' } = {}) {
    if (keepEarlier && forSession && (shownFor === forSession || frozenFor === forSession)) return; // the chat already shows or loads the replacement: nothing of it is the earlier conversation
    shownFor = ''; frozenFor = '';
    if (!resume) forgetReplies(); // another agent: what was waiting to be said belongs to the one before
    const wasPolling = !!historyPollInterval;
    stopLiveHistoryPoll();
    // Free the connections of the previous chat's fetches right away: through
    // the hub, a switch otherwise queues behind them.
    if (activeLoadMoreAbortController) {
        activeLoadMoreAbortController.abort();
        activeLoadMoreAbortController = null;
    }
    if (activeChatAbortController) {
        activeChatAbortController.abort();
        activeChatAbortController = null;
    }
    if (sentinelObserver) {
        sentinelObserver.disconnect();
        sentinelObserver = null;
    }
    const container = document.getElementById("live-history-messages");
    if (container) { if (keepEarlier) freezeEarlier(container); else container.innerHTML = ""; delete container.dataset.turn; } // the turn was the agent before's
    historyGeneration++;
    refreshInFlight = -1;
    // A new chat opens at the bottom. Only scroll events set autoScroll, and
    // the one emptying the container fires after the first page renders.
    state.autoScroll = true;
    syncJumpToLatest(); // the emptied chat is at its bottom: no button, no count from the agent before
    historyMessageCount = 0;
    historyStart = 0;
    historyHasMore = false;
    initialLoadDone = false;
    loadingMore = false;
    if (resume) {
        if (wasPolling) startLiveHistoryPoll();
    }
}
