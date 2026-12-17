import { openTask } from './task_navigation.js';
import { importOnce, loadedModule } from './import_once.js';
const { createFieldPictures, savedWords } = await importOnce('./field_pictures.js');
const { authorLabel } = await importOnce('./board_author.js'); // not a start module since task #22445 moved the row head out of board_table.js
let chatPictures, chatSending = false;
const { agentLinkHtml } = await importOnce('./agent_link.js'); // an agent's name is one shared helper everywhere (#12168)
/* Moved out of render.js as it was (#3795): no behaviour change. */
import { formatHourMinute } from './format.js';
import { morphHtml } from './dom_morph.js';
importOnce('./dom_morph_keyed.js').catch(() => {}); // a post that arrives while a row is open keeps the other rows (task #26982)
import { copyText, OPERATOR_ID, isOperatorId, escapeHtml, showToast, escapeAttr, getAgentColor, askBadge, externalMessageBadge, replyWithHtml, hubUserBadge, boardSenderName, renderBoardMessageBody, setBoardMentionNames, highlightMentionsIn, boardMessageColorStyle } from './utils.js';
import { splitKey, keyLabel, boardFetch, isCloud, LOCAL_SERVER } from './server_base.js';

import { groupTaskQueueRuns, renderTaskQueueRun } from './board_system_lines.js';
const { renderNewPill } = await importOnce('./board_pill_button.js');
const { threadItems } = await importOnce('./board_threads.js'); // a part of the board page's group
const { setReplyStrip } = await importOnce('./board_reply_strip.js');
import { messageAttachmentAttrs, messageAttachmentsHtml } from './board_attachments.js';
import { pollEvery } from './overload.js';
import { resolveBoardArtifacts } from './board_artifacts.js';
import { initGrowingTextarea } from './growing_textarea.js';
import { announceNotice } from './notifications.js';
import { outcomeUnknownLine } from './outcome_unknown.js';
import { setAllRows, applyAskUpdates, onRowActions, boardView, saveBoardView, applyView, forgetOpenRows, refreshReplies, retagMentions, watchFold, dayLineBefore } from './board_table.js';
const { rowParts, replyCounts, senderHtml, showsPerson, watchPeople, askLineHtml } = await importOnce('./board_row_head.js'); // the row head (task #22445): not at start // the Board as a table (#7922): the team page's module at dock width
watchPeople(() => { const el = document.getElementById('board-panel-msgs'); if (el?.dataset.rendered) _renderBoardPanelMessages(el, false); }); // who sent what (task #25340)
import { messageTimeHtml } from './message_time.js';
import { keyRoute, build } from './routes.js';
import { browserLocal } from './safe_storage.js';
import { createBoardSearch } from './board_search.js';
import { menuMove } from './menu_keys.js';
import { state } from './state.js';
const { dropboxConnected } = await importOnce('./dropbox_connected.js'); // Share via Dropbox's entries (#14944): a lazy module loads it through importOnce, so a failed load is retried

// ── Board (right-panel tab) ──────────────────────────────────────
let _boardChatTimer = null;
// Task #25540 (sprint D6): this Coral's live feed carries each board's message counter (board_msgs_rev), moved by every post and delete. While the feed is up, the
// panel's 3 s beat reads only when its board's counter moved since its last read, or every FEED_SAFETY_MS as a safety read (an edit or an answered question
// moves no counter); a counter move reads at once. A board on another computer, a Hub page or a page whose feed is down keeps reading every 3 s as before.
const FEED_SAFETY_MS = 15000;
let _boardChatReadRev, _boardChatReadAt = 0;
function _feedMsgsRev(boardName) {
    const { server, name } = splitKey(boardName);
    if (server !== LOCAL_SERVER || isCloud()) return undefined;
    const ws = state.coralWs, revs = state.boardMsgsRev;
    if (!ws || ws.readyState !== 1 || !revs || !Object.hasOwn(revs, name)) return undefined;
    return revs[name];
}
// The board's counter the server read under (its X-Coral-Board-Msgs-Rev header, taken before the read): a feed frame that comes late with that number is no news.
function _noteReadRev(resp) {
    const h = resp.headers && resp.headers.get('X-Coral-Board-Msgs-Rev');
    if (h) _boardChatReadRev = Number(h);
}
let _boardChatRecheck = false; // a beat or a feed frame came while a read was out: look again when it is back, against the counter that read covered
function _boardChatTick(boardName) {
    if (_boardChatInFlight && _boardChatInFlight === _boardChatGen) { _boardChatRecheck = true; return; }
    const rev = _feedMsgsRev(boardName);
    if (rev !== undefined && rev === _boardChatReadRev && Date.now() - _boardChatReadAt < FEED_SAFETY_MS) return;
    _loadBoardPanelChat(boardName);
}
let _activeBoardChat = null;
let _boardChatGen = 0;   // bumped whenever the board chat panel is rebuilt, to drop stale loads

let _boardChatMessages = [];
let _boardChatTotal = 0;
let _boardChatOffset = 0;   // older messages not loaded yet
// The board the message state above belongs to, and whether its latest page has loaded. The state
// outlives the panel, so switching between agents of one board doesn't load the page again (#3722).
let _boardChatBoard = null;
let _boardChatLoaded = false;
let _boardChatInFlight = 0;   // the panel generation whose load is in flight (0: none)
let _boardChatAgain = false;  // a load was asked for while one was in flight (after a send)
const _BOARD_CHAT_PAGE = 50;
// The panel keeps the newest _BOARD_CHAT_KEEP messages while the reader is at the bottom (#4318): a tab
// left open on a busy board kept every message it ever received and re-templated all of them for each
// new one. Older messages stay behind "Load earlier". The list is cut back a page at a time, so it is
// rebuilt once per page of new messages, not shifted on every one.
const _BOARD_CHAT_KEEP = 300;
let _boardChatSelectMode = false;
let _boardChatSelectedIds = new Set();
let _boardChatPaused = false; // the board's pause, read by the ... menu (its item says Pause board or Resume board) and shown by the banner

// An agent's dock shows what that agent would read (#8484): the messages its read delivers (its @mentions, @all and the rest of the server's one rule), asked of the board with for_subscriber.
// The Orchestrator's dock, and an agent with no member id, shows the whole board; the team page's Board tab is the whole board for everyone.
const SCOPE_KEY = 'coral.board.scope'; // the removed "For this agent | Whole board" choice (#8930): forgotten from the browser when a dock is drawn
let _boardChatScope = '';      // the member whose read the list is (empty: the whole board)
let _boardChatReader = null;   // { id, name } the dock's agent as a board member, or null when its dock shows the whole board
let _boardChatBoardTotal = 0;  // the whole board's count, beside the reader's own
// The panel's Table lists the newest post first, as the Board page's does (task #22599, #22544): rows drawn newest to oldest, earlier ones load at the bottom, a new post goes in at the top and the pin follows the top. The Chat view stays oldest first.
const _newestFirst = () => boardView() === 'table';
const _atLatest = (el, flip = _newestFirst()) => flip ? el.scrollTop < 20 : el.scrollTop >= el.scrollHeight - el.clientHeight - 20;
// The panel shares the Table's label and live region style, but has its own
// count. Only incoming posts count, never older pages or redraws (#27299).
function panelPill(el, n = 0) {
    if ((el._bcUnseen || 0) === n) return;
    el._bcUnseen = n;
    renderNewPill(el.parentElement?.querySelector('.mb-new-pill') || null, n);
}
const _goLatest = (el, flip = _newestFirst()) => { el.scrollTop = flip ? 0 : el.scrollHeight; el._keepGapJumped?.(); panelPill(el); };
/* The reader's place (task #27054, phone walk N2): the first row that starts in view, and how far from the list's top. After the list is drawn again the list
 * scrolls by however far that row moved, so posts arriving above it (the Table, newest first) or a row redrawn above it (a reply count, a queue run) do not push the
 * text. The browser's own anchoring is off here: Safari has none, Chrome's loses its row when the list is rebuilt, and two would move it twice. */
// The row under a resting mouse or a finger is the one read (task #27101, as the Board page): at the Table's top it is held while posts come in above, instead of following the newest.
const _bcRest = { mouse: false, finger: false, key: null, heldTop: false };
const _resting = () => _newestFirst() && (_bcRest.mouse || _bcRest.finger);
function _readingRow(el) {
    const { top, bottom } = el.getBoundingClientRect();
    const held = _bcRest.key && el.querySelector(`:scope > .mb-message[data-message-id="${CSS.escape(_bcRest.key)}"]`);
    if (_resting() && held?.getClientRects().length) return { id: _bcRest.key, y: held.getBoundingClientRect().top - top };
    let clipped = null;
    for (const r of el.querySelectorAll(':scope > .mb-message[data-message-id]')) {
        const b = r.getBoundingClientRect();
        if (b.top >= bottom) break;
        if (!b.height || b.bottom <= top) continue;
        const place = { id: r.dataset.messageId, y: b.top - top };
        if (b.top >= top) return place;
        // A pending picture below the reading position moves the next post, but the text
        // above the picture stays with this post. Once past the picture, hold the next post.
        // Attached thumbnails sit outside the message body.
        for (const img of r.querySelectorAll('img')) {
            if (!img.complete && img.getClientRects().length && img.getBoundingClientRect().top >= top) return place;
        }
        clipped = place; // A tall post may fill the entire view.
    }
    return clipped;
}
const _holdRow = (el, at) => { const r = at && el.querySelector(`:scope > .mb-message[data-message-id="${CSS.escape(at.id)}"]`); if (!r) return; const d = r.getBoundingClientRect().top - el.getBoundingClientRect().top - at.y; if (Math.abs(d) >= 1) el.scrollTop += d; };
function _inDrawOrder(items, flip) { // top-level blocks (a message with the replies drawn under it), newest first in the Table
    if (!flip) return items;
    const blocks = [];
    for (const it of items) { if (it.nested && blocks.length) blocks[blocks.length - 1].push(it); else blocks.push([it]); }
    return blocks.reverse().flat();
}
const scopeQuery = () => (_boardChatScope ? `&for_subscriber=${encodeURIComponent(_boardChatScope)}` : '');

// The dock's search is the board page's search bar in its own instance (board_search.js), asking for the same list the dock shows: for the agent's list, the matches are the search and that list together.
const _dockSearch = createBoardSearch('bd');
const _dockSearchHooks = {
    me: OPERATOR_ID,
    scope: () => _boardChatScope,
    redraw: () => _dockSearch.highlight(document.getElementById('board-panel-msgs')),
    jumpTo: id => _dockJumpTo(id),
    first: async () => { await _dockLoadAllEarlier(); const box = document.getElementById('board-panel-msgs'); if (box) box.scrollTop = _newestFirst() ? box.scrollHeight : 0; }, // the first post is the Table's last row
    latest: () => { const box = document.getElementById('board-panel-msgs'); if (box) _goLatest(box); },
    expandAll: () => setAllRows(document.getElementById('board-panel-msgs'), true),
    collapseAll: () => setAllRows(document.getElementById('board-panel-msgs'), false),
    moreItems: () => _dockMoreItems(),
    tableView: () => boardView() === 'table',
    noMatch: () => (_boardChatScope && _boardChatReader ? { text: `No match in what ${_boardChatReader.name} reads` } : null),
};

// What a rebuild used to reset and a kept panel must reset itself on a switch: select mode, an open @-mention list, the title.
function _resetBoardPanelForSwitch(panel, boardName) {
    if (_boardChatSelectMode) {
        const inputPane = document.getElementById('board-chat-input-pane');
        if (inputPane) inputPane.style.display = '';
        const bar = document.getElementById('board-chat-select-bar');
        if (bar) bar.style.display = 'none';
    }
    const mention = document.getElementById('board-mention-dropdown');
    if (mention && mention.style.display !== 'none') mention.style.display = 'none';
    const title = panel.querySelector('.board-chat-name');
    const label = keyLabel(boardName);
    if (title && title.textContent !== label) title.textContent = label;
}

export function showBoardChatTab(boardName, agent = null) {
    _activeBoardChat = boardName;
    _boardChatReader = agent && agent.subscriber && !agent.orchestrator ? { id: String(agent.subscriber), name: agent.name || String(agent.subscriber) } : null;
    browserLocal.remove(SCOPE_KEY);
    const scope = _boardChatReader ? _boardChatReader.id : '';
    ++_boardChatGen;
    const panel = document.getElementById('agentic-panel-board');
    if (!panel) return;

    // The same board again (another agent of its team): the panel is kept as it is, header, messages and input pane, so a draft in
    // the textarea survives the switch and nothing is rebuilt (#3898; before, every switch rebuilt the panel and wiped the draft).
    // A different board, or a panel that was cleared, is built afresh.
    const sameBoard = _boardChatBoard === boardName && panel.dataset.board === boardName
        && !!panel.querySelector('#board-panel-msgs') && !!panel.querySelector('#board-panel-input');
    if (sameBoard) {
        _resetBoardPanelForSwitch(panel, boardName);
    } else {
        chatPictures?.destroy();
        // The same board again (another agent of its team): the messages element, with its rendered messages, is carried over into
        // the rebuilt panel, so the render below keeps those nodes instead of building them again (#3881).
        const carried = _boardChatLoaded && _boardChatBoard === boardName && _boardChatScope === scope ? document.getElementById('board-panel-msgs') : null;
        if (carried) carried.remove();

        // Populate the board tab content (visibility managed by switchAgenticTab)
        panel.innerHTML = `
            <div class="board-chat-header">
                <span class="board-chat-name sr-only" data-board="${escapeAttr(boardName)}">${escapeHtml(keyLabel(boardName))}</span>
            </div>
            <div class="notice notice-error notice-bar notice-center board-paused-banner" id="board-chat-paused-banner" style="display:none">Board reads are paused — agents cannot see new messages</div>
            <div class="board-chat-msgs-wrap">
                <div id="board-chat-earlier-status" class="sr-only" role="status" aria-live="polite"></div><div id="board-chat-pause-status" class="sr-only" role="status" aria-live="polite"></div><!-- the pause, said once it changes (#13585: its button is gone) --><!-- #7762: "50 earlier messages loaded" -->
                <div id="board-chat-loading" class="mb-earlier-loading" hidden aria-hidden="true">Loading earlier messages&hellip;</div>
                <div class="board-chat-messages" id="board-panel-msgs"></div>
                <div class="mb-new-pill" role="status" aria-live="polite">
                    <button type="button" class="mb-new-pill-btn" hidden></button>
                </div>
            </div>
            <div class="board-chat-input-pane" id="board-chat-input-pane">
                <div class="command-pane-body">
                    <div class="command-editor board-chat-editor-wrap">
                        <textarea class="board-chat-textarea" id="board-panel-input" rows="1" placeholder="Message the team (the Orchestrator reads every post; @ to mention)" aria-label="Message the team"
                            role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="board-mention-dropdown"
                            data-on-keydown="board-chat-key" data-on-input="board-chat-mention" data-board="${escapeAttr(boardName)}"></textarea>
                        <div class="board-mention-dropdown" id="board-mention-dropdown" role="listbox" aria-label="Mention an agent" style="display:none"></div>
                    </div>
                </div>
                <!-- The text and shared picture control precede Send in keyboard order. -->
                <div class="toolbar toolbar-pad command-pane-toolbar board-chat-toolbar">
                    <span class="toolbar-spacer"></span>
                    <button type="button" class="btn btn-primary btn-icon btn-small btn-nav btn-send" data-on-click="board-chat-send" data-board="${escapeAttr(boardName)}" aria-label="Send message" title="Send message (Enter)">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
                    </button>
                </div>
            </div>`;

        if (carried) document.getElementById('board-panel-msgs').replaceWith(carried);

        const messages = panel.querySelector('#board-panel-msgs');
        panel.querySelector('.mb-new-pill-btn').addEventListener('click', () => {
            _goLatest(messages);
            messages.tabIndex = -1;
            messages.focus({ preventScroll: true });
            requestAnimationFrame(() => { if (messages.isConnected) _goLatest(messages); });
        });
        initGrowingTextarea(document.getElementById('board-panel-input'));
        chatPictures = createFieldPictures({ project: boardName, scope: 'chat', field: 'content', hintWhenAdded: true });
        const text = document.getElementById('board-panel-input');
        text.after(chatPictures.node);
        const picker = chatPictures.node.querySelector('.ac-picker'), add = picker.querySelector('button'), file = picker.querySelector('input');
        add.className = 'btn btn-quiet btn-icon btn-small attach-image-btn';
        add.setAttribute('aria-label', 'Attach an image to the team board');
        add.title = add.getAttribute('aria-label');
        const icon = document.createElement('span'); icon.className = 'material-icons'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = 'image'; add.replaceChildren(icon);
        text.parentElement.append(add, file); picker.remove();
        chatPictures.attach(text.parentElement, text); // keep the editor in its original focus-ring ancestry
        importOnce('./keep_gap.js').then(m => m.keepGap(document.getElementById('board-panel-msgs'), document.getElementById('board-panel-input')));

    panel.dataset.board = boardName;
    }

    // A new board, or another reader of it, starts afresh; the same board shows what it had at once, and the poll fetches
    // only what came since.
    if (_boardChatBoard !== boardName || _boardChatScope !== scope) {
        _boardChatBoard = boardName;
        _boardChatScope = scope;
        panelPill(panel.querySelector('#board-panel-msgs'));
        _boardChatBoardTotal = 0;
        forgetOpenRows(); // no row stays open across teams
        _boardChatReplyTo = null; setReplyStrip(document.getElementById('board-panel-input'), null);
        _boardChatLoaded = false;
        _boardChatMessages = [];
        _boardChatTotal = 0;
        _boardChatOffset = 0;
    }
    _boardChatSelectMode = false;
    _boardChatSelectedIds.clear();
    _syncScopeBar(panel);
    _mountDockSearch(panel, boardName);
    if (_boardChatLoaded) _renderBoardPanelMessages(document.getElementById('board-panel-msgs'), true);

    _loadBoardPanelChat(boardName);
    _checkBoardPauseState(boardName);
    // Start polling
    if (_boardChatTimer) clearInterval(_boardChatTimer);
    state.onBoardMsgsRev = () => { if (_boardChatTimer && _activeBoardChat && !document.hidden) _boardChatTick(_activeBoardChat); };
    // Unread counts and notifications keep a slow beat (30 s) while the agent's page is off screen (#3719).
    _boardChatTimer = pollEvery(() => _boardChatTick(boardName), 3000, { whenHidden: true, agentView: 30000 });
}

export function hideBoardChatTab() {
    _dockSearch.reset();
    _activeBoardChat = null;
    ++_boardChatGen;
    _boardChatSelectMode = false;
    _boardChatSelectedIds.clear();
    if (_boardChatTimer) { clearInterval(_boardChatTimer); _boardChatTimer = null; }
    const panel = document.getElementById('agentic-panel-board');
    chatPictures?.destroy(); chatPictures = null;
    panel?.querySelector('#board-panel-msgs')?._bcPictures?.disconnect();
    if (panel) panel.innerHTML = '';
}

function _formatTime(iso) {
    if (!iso) return '';
    return formatHourMinute(new Date(iso));
}

// Loads what's new on the board into the panel. Once the latest page is in, the board is asked
// only for the messages after the newest one shown (after_id), so a steady poll costs one small
// request that returns nothing (#3722). The latest page is loaded again when the total says
// messages were deleted, or a page or more arrived at once.
async function _loadBoardPanelChat(boardName, { full = false } = {}) {
    if (!document.getElementById('board-panel-msgs')) return;
    // Rapid agent/team switching rebuilds the panel while requests are in flight;
    // a response for an older panel must never touch the shared message state.
    const gen = _boardChatGen;
    const stale = () => gen !== _boardChatGen || _activeBoardChat !== boardName;
    _syncMentionNames(boardName); // the board's members, for the @mentions in its messages
    if (_boardChatInFlight === gen) { _boardChatAgain = true; return; } // one at a time, then once more
    _boardChatInFlight = gen;
    _boardChatAgain = false;
    _boardChatReadRev = _feedMsgsRev(boardName); _boardChatReadAt = Date.now(); // taken before the read: a post during it moves the counter past this one (task #25540)
    try {
        const loaded = !full && _boardChatLoaded && _boardChatBoard === boardName;
        if (loaded) {
            const last = _boardChatMessages[_boardChatMessages.length - 1];
            const afterId = last ? last.id : 0;
            const resp = await boardFetch(boardName, `/messages/all?limit=${_BOARD_CHAT_PAGE}&after_id=${encodeURIComponent(afterId)}&format=dashboard${scopeQuery()}`);
            if (!resp.ok) return;
            if (!stale()) _noteReadRev(resp);
            const data = await resp.json();
            if (stale()) return;
            const fresh = (Array.isArray(data?.messages) ? data.messages : []).filter(m => m.id > afterId);
            const expected = _boardChatTotal + fresh.length;
            // The total must be exactly what the panel counts plus the new ones: a message deleted in
            // the same tick as one arrives (a secret, say) still makes it reload, and goes within a poll.
            if (fresh.length < _BOARD_CHAT_PAGE && Number(data.total) === expected) {
                if (!fresh.length) return;
                const byId = new Map([..._boardChatMessages, ...fresh].map(m => [m.id, m]));
                _boardChatMessages = [...byId.values()].sort((a, b) => a.id - b.id);
                applyAskUpdates(_boardChatMessages, data.ask_updates); // a Question these answer says so in the render below (the server's word, #8200)
                _boardChatTotal = expected;
                if (data.board_total !== undefined) _boardChatBoardTotal = Number(data.board_total) || 0;
                const el = document.getElementById('board-panel-msgs');
                _trimBoardChatWindow(el);
                if (el) _renderBoardPanelMessages(el, false, fresh.length);
                return;
            }
            // Deleted messages, or a page or more at once.
        }

        // The latest page (offset=0: no OFFSET scan).
        const resp = await boardFetch(boardName, `/messages/all?limit=${_BOARD_CHAT_PAGE}&offset=0&format=dashboard${scopeQuery()}`);
        if (!resp.ok) return; // a refusal is not an empty board
        if (!stale()) _noteReadRev(resp);
        const data = await resp.json();
        if (stale()) return;
        const messages = Array.isArray(data.messages) ? data.messages : [];
        const total = Number(data.total) || 0;
        const first = !(_boardChatLoaded && _boardChatBoard === boardName);

        _boardChatBoard = boardName;
        const lastId = _boardChatMessages.at(-1)?.id || 0;
        const added = first ? 0 : messages.filter(m => m.id > lastId).length;
        _boardChatMessages = messages;
        _boardChatTotal = total;
        _boardChatBoardTotal = Number(data.board_total) || 0;
        _boardChatOffset = Number(data.before_count) || 0;
        _boardChatLoaded = true;

        const el = document.getElementById('board-panel-msgs');
        if (!el) return;
        _renderBoardPanelMessages(el, first, added);
    } catch { /* ignore */ } finally {
        if (_boardChatInFlight === gen) {
            _boardChatInFlight = 0;
            if (_boardChatAgain && !stale()) { _boardChatAgain = false; _boardChatRecheck = false; _loadBoardPanelChat(boardName); }
            else if (_boardChatRecheck && !stale()) { _boardChatRecheck = false; _boardChatTick(boardName); }
        }
    }
}

// Drops the oldest messages beyond _BOARD_CHAT_KEEP (they count as not loaded, so "Load earlier"
// brings them back), unless the reader is scrolled up among them or selecting messages to export.
function _trimBoardChatWindow(msgsEl) {
    if (_boardChatSelectMode || _boardChatMessages.length <= _BOARD_CHAT_KEEP + _BOARD_CHAT_PAGE) return;
    if (msgsEl && !_atLatest(msgsEl)) return;
    const drop = _boardChatMessages.length - _BOARD_CHAT_KEEP;
    _boardChatMessages = _boardChatMessages.slice(drop);
    _boardChatOffset += drop;
}

// Earlier messages load by themselves when the reader scrolls near the top (#7762, as the team page's Messages tab does): no button and no count. "Loading earlier messages..." floats over the
// top of the list while a page is out (it takes no room, so nothing shifts), a screen reader hears how many were added, and "Start of the board" is the list's first line once the first message is loaded.
let _boardChatEarlierBusy = false;

function _sayBoardChatEarlier(text) {
    const el = document.getElementById('board-chat-earlier-status');
    if (el && el.textContent !== text) el.textContent = text;
}

function _setBoardChatLoading(on) {
    const el = document.getElementById('board-chat-loading');
    if (el && el.hidden === on) el.hidden = !on;
    if (on) _sayBoardChatEarlier('Loading earlier messages\u2026');
}

/** A list the loaded messages do not fill has nothing to scroll: the page before loads without a scroll event. */
function _fillBoardChatTop(msgsEl) {
    if (msgsEl && msgsEl.clientHeight > 0 && _boardChatOffset > 0 && !_boardChatEarlierBusy && msgsEl.scrollHeight <= msgsEl.clientHeight + 80) _loadEarlierBoardChat();
}

function _wireBoardChatScroll(msgsEl) {
    if (msgsEl._bcScrollWired) return;
    msgsEl._bcScrollWired = true;
    msgsEl.addEventListener('scroll', () => {
        if (msgsEl._bcUnseen && _atLatest(msgsEl)) panelPill(msgsEl);
        const near = _newestFirst() ? msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 80 : msgsEl.scrollTop < 80;
        if (near && _boardChatOffset > 0) _loadEarlierBoardChat();
        // A delayed scroll event from our own correction may arrive after the next
        // picture grew. Sampling the row again then loses that second change.
        if (!_sameTop(msgsEl)) _notePlace(msgsEl);
    }, { passive: true });
    // Image layout can precede load or follow it by a frame. Observe the
    // picture rows themselves, including a failed image replaced by a chip.
    const settle = () => {
        if (!msgsEl.clientHeight || !_sameTop(msgsEl)) return;
        if (msgsEl._bcPlace) _holdRow(msgsEl, msgsEl._bcPlace);
        else if (_stillFollowing(msgsEl)) _goLatest(msgsEl);
        _notePlace(msgsEl);
    };
    if (typeof ResizeObserver === 'function') msgsEl._bcPictures = new ResizeObserver(settle);
    else {
        const late = e => { if (e.target?.tagName === 'IMG') requestAnimationFrame(settle); };
        msgsEl.addEventListener('load', late, true);
        msgsEl.addEventListener('error', late, true);
    }
    const keyOf = t => t?.closest?.('.mb-message[data-message-id]')?.dataset.messageId ?? null;
    msgsEl.addEventListener('pointerover', e => { if (e.pointerType === 'touch') return; _bcRest.mouse = true; _bcRest.key = keyOf(e.target) ?? _bcRest.key; }, { passive: true });
    msgsEl.addEventListener('pointerleave', e => { // a mouse that came to rest at the top and leaves untouched: the list goes back to its top with the new posts
        if (e.pointerType === 'touch') return;
        const back = _bcRest.heldTop && _bcRest.mouse;
        _bcRest.mouse = false; _bcRest.key = null; _bcRest.heldTop = false;
        if (back && _newestFirst() && !e.relatedTarget?.closest?.('.mb-new-pill')) { _goLatest(msgsEl, true); _notePlace(msgsEl); }
    }, { passive: true });
    msgsEl.addEventListener('touchstart', e => { _bcRest.finger = true; _bcRest.key = keyOf(e.target); }, { passive: true });
    for (const k of ['touchend', 'touchcancel']) msgsEl.addEventListener(k, () => { _bcRest.finger = false; _bcRest.heldTop = false; if (!_bcRest.mouse) _bcRest.key = null; }, { passive: true });
    for (const k of ['wheel', 'keydown', 'pointerdown']) msgsEl.addEventListener(k, () => { _bcRest.heldTop = false; }, { passive: true });
}
/** The row the reader is on, kept for a late picture; none at the latest post, which the list follows: where it was then is kept too. */
function _notePlace(msgsEl) { msgsEl._bcPlace = _atLatest(msgsEl) ? null : _readingRow(msgsEl); msgsEl._bcTop = msgsEl.clientHeight ? msgsEl.scrollTop : -1; }
/** Following: last seen at the latest post and not moved since. A picture or a card that grew below it left it short of the bottom, which is not the reader scrolling up (task #27242). */
const _sameTop = el => Math.abs(el.scrollTop - el._bcTop) < 1;
const _stillFollowing = el => el._bcPlace === null && _sameTop(el);

async function _loadEarlierBoardChat() {
    if (!_activeBoardChat || _boardChatOffset <= 0 || !_boardChatMessages.length || _boardChatEarlierBusy) return;
    const msgsEl = document.getElementById('board-panel-msgs');
    if (!msgsEl) return;
    const boardName = _activeBoardChat;
    const gen = _boardChatGen;
    _boardChatEarlierBusy = true;
    _setBoardChatLoading(true);
    try {
        const resp = await boardFetch(boardName, `/messages/all?limit=${_BOARD_CHAT_PAGE}&before_id=${encodeURIComponent(_boardChatMessages[0].id)}&format=dashboard${scopeQuery()}`);
        if (!resp.ok) return;
        const data = await resp.json();
        // The panel may have switched boards or reloaded while this was in flight.
        if (gen !== _boardChatGen || _activeBoardChat !== boardName) return;
        const messages = Array.isArray(data.messages) ? data.messages : [];

        // Save scroll height to preserve position after prepending
        const prevScrollHeight = msgsEl.scrollHeight, prevScrollTop = msgsEl.scrollTop;

        const had = _boardChatMessages.length;
        const byId = new Map([...messages, ..._boardChatMessages].map(m => [m.id, m]));
        _boardChatMessages = [...byId.values()].sort((a, b) => a.id - b.id);
        _boardChatOffset = Number(data.before_count) || 0;

        _renderBoardPanelMessages(msgsEl, false);

        // Restore scroll position so user stays where they were
        msgsEl.scrollTop = _newestFirst() ? prevScrollTop : msgsEl.scrollHeight - prevScrollHeight; // the Table adds the earlier rows below: the place does not move
        const added = _boardChatMessages.length - had;
        _sayBoardChatEarlier(added > 0 ? `${added} earlier message${added === 1 ? '' : 's'} loaded${_boardChatOffset <= 0 ? '. This is the start of the board' : ''}.` : '');
    } catch { /* ignore */ } finally {
        _boardChatEarlierBusy = false;
        _setBoardChatLoading(false);
        _fillBoardChatTop(msgsEl);
    }
}
(window.__coral ||= {})._loadEarlierBoardChat = _loadEarlierBoardChat;
/** Tests: how many messages the panel holds and how many of the board are not loaded yet. */
(window.__coral ||= {}).boardChatCounts = () => ({ shown: _boardChatMessages.length, notLoaded: _boardChatOffset });

/** An empty board says what to do next (#5989): tell the lead what to build, the agent named Orchestrator, else the board's first member; the compose box is focused by the caller. */
function _emptyBoardLine() {
    const subs = (_boardSubscribers[_activeBoardChat] || []).filter(s => !isOperatorId(s.subscriber_id));
    const lead = subs.find(s => (s.job_title || s.subscriber_id) === 'Orchestrator') || subs[0];
    return lead ? `No messages on the board yet. Agents post here as they work. Tell @${lead.job_title || lead.subscriber_id} what to build below, or open an agent to see it start.` : 'No messages on the board yet. Agents post here as they work.';
}

function _renderBoardPanelMessages(msgsEl, scrollToBottom, added = 0) {
    if (!msgsEl) return;
    const messages = _boardChatMessages;
    if (!_newestFirst() || !messages.length) panelPill(msgsEl);
    if (!messages.length && _boardChatOffset <= 0) {
        if (_boardChatScope && _boardChatReader) msgsEl.innerHTML = `<div class="empty-state empty-state-tight">${escapeHtml(`Nothing for ${_boardChatReader.name} yet.`)}</div>`; // nothing for this agent yet
        else msgsEl.innerHTML = `<div class="empty-state empty-state-tight">${escapeHtml(_emptyBoardLine())}</div>`;
        msgsEl.dataset.rendered = '1';
        _syncScopeNote();
        return;
    }
    const flip = _newestFirst();
    const held = !scrollToBottom && flip && _resting() && _atLatest(msgsEl, flip);
    if (held) _bcRest.heldTop = true;
    const wasAtBottom = !held && (scrollToBottom || _atLatest(msgsEl, flip) || _stillFollowing(msgsEl));
    msgsEl.style.overflowAnchor = 'none';
    // A refresh can land between image layout and the load callback. Just as
    // for following, keep the pre-layout position until the reader moves.
    const reading = !wasAtBottom && ((!_resting() && _sameTop(msgsEl) && msgsEl._bcPlace) || _readingRow(msgsEl));

    // No "Load earlier" button or count (#7762): earlier messages load on scroll-up. Once the board's first message is loaded, a quiet line says so.
    const loadEarlierHtml = _boardChatOffset <= 0 ? '<div class="mb-earlier-line">Start of the board</div>' : '';
    _wireBoardChatScroll(msgsEl);

    // Runs of task-queue lines are one collapsed row (#3343), except in select mode.
    const items = threadItems(groupTaskQueueRuns(messages, !_boardChatSelectMode));
    // Unchanged messages keep their nodes (and the artifact images and links already resolved in them); only new or changed ones
    // are built (#3881: the whole page was rebuilt on every agent switch, 170 to 200 ms over five switches).
    const lastWhen = (it) => it.kind === 'queue' ? it.msgs[it.msgs.length - 1].created_at : it.m.created_at;
    applyView(msgsEl, boardView());
    watchFold(msgsEl, { always: true }); // the dock is narrow: its rows are always the folded two lines
    const replies = replyCounts(messages);
    const drawn = _inDrawOrder(items, flip), at = new Map(items.map((it, i) => [it, i]));
    const rowsHtml = drawn.map((item, k) => {
        const i = at.get(item); // its place in time: grouping looks at the post before it in time
        const above = flip ? drawn.slice(0, k).findLast(x => !x.nested) : items[i - 1]; // newest first: the post above, not a reply under it (a reply after midnight drew its post's day twice)
        const day = item.nested ? '' : dayLineBefore(item.kind === 'queue' ? item.msgs[0].created_at : item.m.created_at, k > 0 && above ? lastWhen(above) : null); // a day line above the first row drawn of each day
        if (item.kind === 'queue') return day + renderTaskQueueRun(item, _formatTime);
        const m = item.m;
        const agent = boardSenderName(m);
        const color = getAgentColor(agent);
        const prev = i > 0 && items[i - 1].kind === 'msg' ? items[i - 1].m : null;
        const prevAgent = prev ? (boardSenderName(prev)) : null;
        const sameAsPrev = agent === prevAgent && (m.person || '') === (prev?.person || ''); // two people both sent as the Operator are two senders (task #25340)
        const spacing = sameAsPrev && !item.nested ? 'mb-message-grouped' : 'mb-message-first';
        const isLeader = /orchestrator/i.test(agent) || isOperatorId(m.subscriber_id || m.session_id);
        const alignClass = isLeader ? ' board-msg-left' : ' board-msg-right';

        const selectedClass = _boardChatSelectMode && _boardChatSelectedIds.has(m.id) ? ' mb-message-selected' : '';
        const checkbox = _boardChatSelectMode ? `<input type="checkbox" class="check mb-select-checkbox" data-msg-id="${Number(m.id)}" ${_boardChatSelectedIds.has(m.id) ? 'checked' : ''} data-on-click="board-chat-msg-select">` : '';
        const parent = m.reply_to ? messages.find(x => x.id === m.reply_to) : null;
        const parts = rowParts(m, { agent, timeHtml: messageTimeHtml(m.created_at), moreLabel: '', replyName: m.reply_to ? (parent ? (boardSenderName(parent)) : 'an earlier message') : '', more: false, idp: 'dbd', replies: replies[m.id] || 0, server: splitKey(_activeBoardChat || '').server, all: messages });
        return day + `<div class="mb-message ${spacing}${alignClass}${selectedClass}${parts.classes}${item.nested ? ' mb-thread-reply' : ''}"${parts.attrs} data-message-id="${Number(m.id)}"${m.reply_to ? ` data-reply-to="${Number(m.reply_to)}"` : ''}${messageAttachmentAttrs(m)} style="${boardMessageColorStyle(color)}">
            ${parts.toggle}
            <div class="mb-message-header">
                ${checkbox}
                <span class="mb-agent-name">${m.icon ? escapeHtml(m.icon) + ' ' : ''}${senderHtml(m, agentLinkHtml(agent, { board: _activeBoardChat || '', text: authorLabel(m, agent, _activeBoardChat || '') }), splitKey(_activeBoardChat || '').server, messages)}</span>
                ${externalMessageBadge(m)}${showsPerson(m, splitKey(_activeBoardChat || '').server, messages) ? '' : hubUserBadge(m)}${askBadge(m)}
                <span class="mb-message-time">${_formatTime(m.created_at)}</span>${loadedModule('./team_pause.js')?.queuedBadge(m, _activeBoardChat) || ''}
            </div>
            ${parts.tagsOpen}
            <div class="mb-message-body" id="${escapeAttr(parts.bodyId)}">${renderBoardMessageBody(m, _activeBoardChat || '')}</div>
            ${askLineHtml(m, splitKey(_activeBoardChat || '').server)}
            ${messageAttachmentsHtml(m)}
            ${replyWithHtml(m)}
            ${parts.actions}
        </div>`;
    }).join('');
    morphHtml(msgsEl, flip ? rowsHtml + loadEarlierHtml : loadEarlierHtml + rowsHtml); // the Table ends with its first post: the line is below the rows
    refreshReplies(msgsEl);
    resolveBoardArtifacts(msgsEl, _activeBoardChat ? splitKey(_activeBoardChat).server : undefined, _activeBoardChat || '');
    if (wasAtBottom) _goLatest(msgsEl, flip);
    else _holdRow(msgsEl, reading); // the row the reader is on stays where it is (task #27054)
    if (added && flip && !_atLatest(msgsEl)) panelPill(msgsEl, (msgsEl._bcUnseen || 0) + added);
    if (msgsEl._bcPictures) {
        msgsEl._bcPictures.disconnect();
        // Resizing the panel can rewrap text above the reader without resizing any picture row.
        msgsEl._bcPictures.observe(msgsEl);
        for (const img of msgsEl.querySelectorAll('.mb-message img')) {
            const row = img.closest('.mb-message');
            msgsEl._bcPictures.observe(row);
        }
    }
    _notePlace(msgsEl); // and where it is now, for a picture that arrives later (task #27072)
    msgsEl.dataset.rendered = '1';
    _syncScopeNote();
    _dockSearch.highlight(msgsEl);
    _fillBoardChatTop(msgsEl);
    // Update select bar if in select mode
    if (_boardChatSelectMode) _updateBoardChatSelectBar();
}

function _toggleBoardChatSelect() {
    _boardChatSelectMode = !_boardChatSelectMode;
    _boardChatSelectedIds.clear();
    // Hide chat input when in select mode
    const inputPane = document.getElementById('board-chat-input-pane');
    if (inputPane) inputPane.style.display = _boardChatSelectMode ? 'none' : '';
    _updateBoardChatSelectBar();
    const msgsEl = document.getElementById('board-panel-msgs');
    if (msgsEl) _renderBoardPanelMessages(msgsEl, false);
}
(window.__coral ||= {})._toggleBoardChatSelect = _toggleBoardChatSelect;

export function _toggleBoardChatMsgSelect(msgId, checked) {
    if (checked) {
        _boardChatSelectedIds.add(msgId);
    } else {
        _boardChatSelectedIds.delete(msgId);
    }
    const cb = document.querySelector(`#board-panel-msgs .mb-select-checkbox[data-msg-id="${msgId}"]`);
    if (cb) cb.closest('.mb-message').classList.toggle('mb-message-selected', checked);
    _updateBoardChatSelectBar();
}

export function _boardChatSelectAll() {
    _boardChatMessages.forEach(m => _boardChatSelectedIds.add(m.id));
    const msgsEl = document.getElementById('board-panel-msgs');
    if (msgsEl) _renderBoardPanelMessages(msgsEl, false);
}

export function _boardChatSelectNone() {
    _boardChatSelectedIds.clear();
    const msgsEl = document.getElementById('board-panel-msgs');
    if (msgsEl) _renderBoardPanelMessages(msgsEl, false);
}

export function _cancelBoardChatSelect() {
    _boardChatSelectMode = false;
    _boardChatSelectedIds.clear();
    // Restore chat input
    const inputPane = document.getElementById('board-chat-input-pane');
    if (inputPane) inputPane.style.display = '';
    _updateBoardChatSelectBar();
    const msgsEl = document.getElementById('board-panel-msgs');
    if (msgsEl) _renderBoardPanelMessages(msgsEl, false);
}

function _updateBoardChatSelectBar() {
    const panel = document.getElementById('agentic-panel-board');
    if (!panel) return;
    let bar = document.getElementById('board-chat-select-bar');
    if (!_boardChatSelectMode) {
        if (bar) bar.style.display = 'none';
        return;
    }
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'board-chat-select-bar';
        bar.className = 'mb-select-bar';
        panel.appendChild(bar);
    }
    const count = _boardChatSelectedIds.size;
    bar.innerHTML = `
        <span class="mb-select-count">${count} selected</span>
        <button class="btn btn-small" data-on-click="board-chat-select-all">Select All</button>
        <button class="btn btn-small" data-on-click="board-chat-select-none">None</button>
        <button class="btn btn-small btn-primary" data-on-click="board-chat-export" ${count === 0 ? 'disabled' : ''}>Export Markdown</button>
        <button class="btn btn-small board-chat-share-dropbox" data-on-click="board-chat-share-dropbox" ${count === 0 ? 'disabled' : ''} hidden>Share via Dropbox…</button>
        <button class="btn btn-small" data-on-click="board-chat-select-cancel">Cancel</button>
    `;
    bar.style.display = '';
    // Share via Dropbox (#14944): this computer's own board, outside Coral Hub, while Dropbox is connected.
    if (!isCloud() && splitKey(_activeBoardChat).server === LOCAL_SERVER) dropboxConnected().then(on => { const b = bar.querySelector('.board-chat-share-dropbox'); if (b && on) b.hidden = false; });
}

/** Share via Dropbox (#14944): the selected messages, oldest first, as one page built and previewed by the server. */
export async function _shareBoardChatSelected() {
    const ids = _boardChatMessages.filter(m => _boardChatSelectedIds.has(m.id)).sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '')).map(m => m.id);
    if (!ids.length || !_activeBoardChat) return;
    const opener = document.querySelector('#board-chat-select-bar .board-chat-share-dropbox');
    const m = await importOnce('./dropbox_share.js');
    m.openChatShareDialog({ project: splitKey(_activeBoardChat).name, ids, opener });
}

export async function _exportBoardChatSelected() {
    const selected = _boardChatMessages
        .filter(m => _boardChatSelectedIds.has(m.id))
        .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
    if (!selected.length) return;

    const project = _activeBoardChat || 'board';
    const now = new Date().toLocaleString();
    let md = `# ${project} — Exported Chat\n\n`;
    md += `**Exported**: ${now} · **Messages**: ${selected.length}\n\n---\n\n`;
    for (const m of selected) {
        const agent = boardSenderName(m);
        const time = _formatTime(m.created_at);
        md += `### ${agent} — ${time}\n${m.content}\n\n`;
    }
    md += `---\n*Exported from Coral*\n`;

    try {
        if (!(await copyText(md))) throw new Error('Copy failed');
        showToast(`Copied ${selected.length} messages to clipboard`);
    } catch { showToast('Could not copy; downloading the messages instead', true); }

    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project}-selected-export.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    _cancelBoardChatSelect();
}

let _boardChatReplyTo = null; // { id, name }: the message the box's text answers (Reply), sent as reply_to while the text still starts with the name

/** The dock's ... menu (the search row's, #13585 the Operator): Show as table or chat (the choice is the team page's: one remembered setting), Pause or Resume the board, Export and the full board come first, then its
 *  own Expand, Collapse and Jump items. The paused state stays on the board as its banner. Drawn each time the menu opens, from the state. */
function _dockMoreItems() {
    const boardName = _activeBoardChat;
    const toChat = boardView() !== 'chat';
    return [
        { label: toChat ? 'Show as chat' : 'Show as table', run: () => {
            const v = toChat ? 'chat' : 'table';
            saveBoardView(v);
            const box = document.getElementById('board-panel-msgs');
            if (box) { // Table and Chat draw the posts in opposite orders: drawn again, at the latest post if you were there, else at the post you were reading
                const latest = _atLatest(box, v !== 'table'), was = [...box.querySelectorAll(':scope > .mb-message')].find(r => r.getBoundingClientRect().bottom > box.getBoundingClientRect().top + 1)?.dataset.messageId;
                applyView(box, v);
                _renderBoardPanelMessages(box, false);
                if (latest) _goLatest(box); else if (was) box.querySelector(`:scope > .mb-message[data-message-id="${CSS.escape(String(was))}"]`)?.scrollIntoView({ block: 'start' });
            }
        } },
        { label: _boardChatPaused ? 'Resume team' : 'Pause team', run: () => boardName && _toggleBoardChatPause(boardName) },
        { label: _boardChatSelectMode ? 'Stop exporting' : 'Export', run: () => _toggleBoardChatSelect() },
        { label: 'Open full board', run: () => { const s = state.currentSession; if (boardName) window.selectBoardProject(boardName, null, s && s.type === 'live' ? { backTo: s } : {}); } },
    ];
}

/** The search row under the scope row (or the head): the board's search bar in the dock. */
function _mountDockSearch(panel, boardName) {
    let host = panel.querySelector(':scope > .board-chat-search');
    if (!host) {
        host = document.createElement('div'); host.className = 'board-chat-search';
        (panel.querySelector(':scope > .board-chat-scope') || panel.querySelector('.board-chat-header')).after(host);
    }
    _dockSearch.mount(host, boardName, _dockSearchHooks);
}

/** The older pages the dock has not loaded yet, until the message asked for is in the list (or the board's start is). */
async function _dockLoadAllEarlier(untilId = null) {
    for (let i = 0; i < 400 && _boardChatOffset > 0 && (untilId === null || !_boardChatMessages.some(m => m.id === untilId)); i++) {
        const before = _boardChatMessages.length;
        await _loadEarlierBoardChat();
        if (_boardChatMessages.length === before && _boardChatOffset > 0) await new Promise(r => setTimeout(r, 50)); // sleep-ok: a page already loading: wait for it
    }
}

/** A match of the dock's search: its page is loaded, the row scrolled to the middle, the matches marked. */
async function _dockJumpTo(id) {
    await _dockLoadAllEarlier(id);
    const box = document.getElementById('board-panel-msgs');
    if (!box) return;
    const row = box.querySelector(`:scope > .mb-message[data-message-id="${CSS.escape(String(id))}"]`);
    if (row) row.scrollIntoView({ block: 'center' });
    _dockSearch.highlight(box);
}

/** The scope row under the dock's head: one quiet line saying what the agent's list is. Not drawn for the Orchestrator or an agent with no member id. */
function _syncScopeBar(panel) {
    let bar = panel.querySelector(':scope > .board-chat-scope');
    if (!_boardChatReader) { bar?.remove(); return; }
    if (!bar) {
        bar = document.createElement('div'); bar.className = 'board-chat-scope';
        const note = document.createElement('p'); note.className = 'board-chat-scope-note'; note.id = 'board-chat-scope-note';
        bar.append(note);
        panel.querySelector('.board-chat-header').after(bar);
    }
    _syncScopeNote();
}

/** "Showing what Ada reads: its mentions, @all, its replies and its own posts. 12 of 184 messages": whenever the dock is an agent's. */
function _syncScopeNote() {
    const note = document.getElementById('board-chat-scope-note');
    if (!note) return;
    const text = _boardChatScope && _boardChatReader
        ? `Showing what ${_boardChatReader.name} reads: its mentions, @all, its replies and its own posts.${_boardChatLoaded && _boardChatBoardTotal ? ` ${_boardChatTotal}\u00a0of\u00a0${_boardChatBoardTotal}\u00a0messages` : ''}`
        : '';
    if (note.textContent !== text) note.textContent = text;
    note.hidden = !text;
}

/** Reply in the dock: "@Sender " at the start of the box's text and the focus in it. */
function _boardChatReply(id, name) {
    const input = document.getElementById('board-panel-input');
    if (!input) return;
    const prefix = `@${name} `;
    if (!input.value.toLowerCase().startsWith(prefix.toLowerCase())) input.value = prefix + input.value;
    _boardChatReplyTo = { id: Number(id), name };
    setReplyStrip(input, { ..._boardChatReplyTo, text: (_boardChatMessages || []).find(m => Number(m.id) === Number(id))?.content }, () => { _boardChatReplyTo = null; });
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
}

/** Copy link in the dock: the message's own address (the team page's Board tab with the message's number). */
async function _boardChatCopyLink(id) {
    if (!_activeBoardChat) return;
    try { if (!(await copyText(`${location.origin}${build(keyRoute('team', _activeBoardChat, 'messages', Number(id)))}`))) throw new Error('Copy failed'); showToast('Link copied'); } catch { showToast('Could not copy the link', true); }
}

onRowActions('.board-chat-messages', { reply: _boardChatReply, link: _boardChatCopyLink, task: (id, el) => openTask(_activeBoardChat, id, el) });

async function _sendBoardChat(boardName) {
    const inputEl = document.getElementById('board-panel-input'), pictures = chatPictures;
    if (!inputEl || chatSending || boardName !== _activeBoardChat) return;
    const content = inputEl.value.trim();
    if (!content && !pictures?.hexes().length) return;
    chatSending = true;
    const list = document.getElementById('board-panel-msgs');
    if (list) { _goLatest(list); _notePlace(list); } // Send takes you to the latest post, and the list follows from there (task #27242)
    try {
        const payload = pictures?.payload();
        const resp = await boardFetch(boardName, '/messages', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ subscriber_id: OPERATOR_ID, as: 'Operator', content, ...payload, ...(_boardChatReplyTo ? { reply_to: _boardChatReplyTo.id } : {}) }),
        });
        if (!resp.ok) throw new Error(await outcomeUnknownLine(resp) || 'Could not send to the team. Your draft is still here.');
        const out = await resp.json().catch(() => ({}));
        if (inputEl.isConnected && chatPictures === pictures) {
            if (inputEl.value.trim() === content) inputEl.value = '';
            pictures?.clear(); _boardChatReplyTo = null; setReplyStrip(inputEl, null);
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            _loadBoardPanelChat(boardName);
        }
        if (out.pictures_not_saved) showToast(savedWords(out, ''), true); else announceNotice('Message sent');
    } catch (e) { showToast(e.message || 'Could not send to the team. Your draft is still here.', true); }
    finally { chatSending = false; }
}
(window.__coral ||= {})._sendBoardChat = _sendBoardChat;

/** The board's pause as the dock shows it: the state the menu words come from, and the banner. Also called by the Board page when it pauses or resumes the board. */
export function _setBoardChatPaused(paused, say = true) {
    const changed = _boardChatPaused !== !!paused;
    _boardChatPaused = !!paused;
    const banner = document.getElementById('board-chat-paused-banner');
    if (banner) banner.style.display = _boardChatPaused ? '' : 'none';
    if (changed && _boardChatLoaded) _renderBoardPanelMessages(document.getElementById('board-panel-msgs'), false); // the rows say Queued, or stop saying it (#15378)
    const live = document.getElementById('board-chat-pause-status');
    if (live && say && changed) live.textContent = _boardChatPaused ? 'Board paused: agents stop receiving new messages.' : 'Board resumed: agents receive messages again.'; // a polite live region, as the pause icon's name used to change under the reader
}
(window.__coral ||= {})._setBoardChatPaused = _setBoardChatPaused;

export async function _toggleBoardChatPause(boardName) {
    const wasPaused = _boardChatPaused;
    const endpoint = wasPaused ? 'resume' : 'pause';
    try {
        await boardFetch(boardName, `/${endpoint}`, { method: 'POST' });
        _setBoardChatPaused(!wasPaused);
        await _checkBoardPauseState(boardName); // the pause time too, so the chat's rows say Queued (#15378)
        if (boardName === state.boardPageProject) importOnce('./team_pause.js').then(m => m.readTeamPause(boardName)); // the team page on screen says it too (#15331)
    } catch { /* ignore */ }
}

async function _checkBoardPauseState(boardName) {
    try {
        const resp = await boardFetch(boardName, `/paused`);
        const data = await resp.json();
        _setBoardChatPaused(!!data.paused, false); // the state on arrival is read, not announced
        const tp = data.paused ? await importOnce('./team_pause.js') : loadedModule('./team_pause.js'); // lazy: a team never paused loads nothing
        if (tp) { tp.noteDockPause(boardName, data); if (_boardChatLoaded && boardName === _activeBoardChat) _renderBoardPanelMessages(document.getElementById('board-panel-msgs'), false); }
    } catch { /* ignore */ }
}

// Board chat @mention autocomplete
let _boardSubscribers = {};
let _mentionBoard = '';
/** The board's member names for @mention highlighting, once per board: fetched (or taken from the @ picker's cache), then the bodies on screen are marked in place if the names changed. */
async function _syncMentionNames(boardName) {
    if (_mentionBoard === boardName) return;
    _mentionBoard = boardName;
    try {
        if (!_boardSubscribers[boardName]) { const r = await boardFetch(boardName, `/subscribers`); if (!r.ok) { _mentionBoard = ''; return; } _boardSubscribers[boardName] = await r.json(); }
    } catch { _mentionBoard = ''; return; }
    if (_activeBoardChat !== boardName) return;
    const subs = Array.isArray(_boardSubscribers[boardName]) ? _boardSubscribers[boardName] : [];
    if (setBoardMentionNames(subs.flatMap(s => [s.job_title, s.subscriber_id]))) { highlightMentionsIn(document.getElementById('board-panel-msgs')); retagMentions(document.getElementById('board-panel-msgs')); } // in place: nothing is redrawn
    const empty = document.querySelector('#board-panel-msgs > .empty-state.empty-state-tight'); // an empty board names its lead once the members are known
    if (empty && empty.textContent !== _emptyBoardLine()) empty.textContent = _emptyBoardLine();
}
export async function _boardMentionInput(event, boardName) {
    const input = event.target;
    const text = input.value;
    const cursor = input.selectionStart;
    const beforeCursor = text.slice(0, cursor);
    const dropdown = document.getElementById('board-mention-dropdown');
    if (!dropdown) return;

    // Find @ trigger
    const atMatch = beforeCursor.match(/@(\w*)$/);
    if (!atMatch) { _closeBoardMentions(); return; }
    const query = atMatch[1].toLowerCase();

    // Fetch subscribers if not cached
    if (!_boardSubscribers[boardName]) {
        try {
            const resp = await boardFetch(boardName, `/subscribers`);
            _boardSubscribers[boardName] = await resp.json();
        } catch { _boardSubscribers[boardName] = []; }
    }

    const subs = (_boardSubscribers[boardName] || [])
        .map(s => s.job_title || s.session_id || 'unknown')
        .filter(name => name.toLowerCase().includes(query));

    if (subs.length === 0) { _closeBoardMentions(); return; }

    dropdown.innerHTML = subs.map((name, i) =>
        `<div class="board-mention-item" id="board-mention-opt-${Number(i)}" role="option" aria-selected="false" data-on-mousedown="board-mention-pick" data-name="${escapeAttr(name)}">${escapeHtml(name)}</div>`
    ).join('');
    const first = dropdown.querySelector('.board-mention-item');
    first.classList.add('active');
    first.setAttribute('aria-selected', 'true');
    dropdown.style.display = 'block';
    _syncBoardMentions();
}

function _closeBoardMentions() {
    const dropdown = document.getElementById('board-mention-dropdown');
    if (dropdown) dropdown.style.display = 'none';
    _syncBoardMentions();
}

/** The combobox attributes follow the list: expanded while it shows, and the highlighted option is the active descendant. */
function _syncBoardMentions() {
    const input = document.getElementById('board-panel-input');
    const dropdown = document.getElementById('board-mention-dropdown');
    if (!input || !dropdown) return;
    const open = dropdown.style.display !== 'none';
    input.setAttribute('aria-expanded', String(open));
    const active = open && dropdown.querySelector('.board-mention-item.active');
    if (active) input.setAttribute('aria-activedescendant', active.id); else input.removeAttribute('aria-activedescendant');
}

/** Arrow keys move through the @mention list, Enter or Tab picks the highlighted name, Escape closes it. True when the key was used. */
export function _boardMentionKey(event) {
    const dropdown = document.getElementById('board-mention-dropdown');
    if (!dropdown || dropdown.style.display === 'none') return false;
    const items = [...dropdown.querySelectorAll('.board-mention-item')];
    if (!items.length) return false;
    const at = Math.max(0, items.findIndex(i => i.classList.contains('active')));
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const next = menuMove(event.key, items.length, at);
        items.forEach((it, i) => { it.classList.toggle('active', i === next); it.setAttribute('aria-selected', String(i === next)); });
        items[next].scrollIntoView?.({ block: 'nearest' });
        _syncBoardMentions();
    } else if ((event.key === 'Enter' && !event.ctrlKey && !event.metaKey) || event.key === 'Tab') {
        _insertBoardMention(items[at].dataset.name);
    } else if (event.key === 'Escape') {
        _closeBoardMentions();
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
}

export function _insertBoardMention(name) {
    const input = document.getElementById('board-panel-input');
    if (!input) return;
    const text = input.value;
    const cursor = input.selectionStart;
    const beforeCursor = text.slice(0, cursor);
    const atIdx = beforeCursor.lastIndexOf('@');
    if (atIdx === -1) return;
    const after = text.slice(cursor);
    input.value = beforeCursor.slice(0, atIdx) + '@' + name + ' ' + after;
    input.selectionStart = input.selectionEnd = atIdx + name.length + 2;
    input.focus();
    _closeBoardMentions();
}
