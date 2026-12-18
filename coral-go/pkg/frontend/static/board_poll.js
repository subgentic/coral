/* The board's poll: new messages while a board is open (moved out of message_board.js, #8399; no behaviour change). */
import { importOnce } from './import_once.js';
import { fetchMessages, PAGE_SIZE, mergeMessages } from './board_fetch.js';
const { isSelectMode } = await importOnce('./board_export.js'); // a part of the board page's group: loaded with it
import { applyAskUpdates, refreshAsk } from './board_table.js';
import { pollEvery } from './overload.js';
import { platform } from './platform/detect.js';
import { bs } from './board_state.js';
import { state } from './state.js';
const { ROW, appendNewMessages, atLatest, renderMessages, updateBoardHeader } = await importOnce('./board_window.js'); // a part of the board page's group: loaded with it
const { loadBoardSubscribers } = await importOnce('./board_members.js'); // a part of the board page's group: loaded with it

let pollTimer = null;

let _pollInFlight = false;
let postedVersion = 0, refreshPosted = false;
let _pollAgain = false; // a post landed while a read was out: read once more
let _pushRev;           // the board's message counter at the last read the live feed asked for

// The saved POST answer is already a board row. A later read reconciles gaps and
// counts; it must also run when an older poll was already waiting on the network.
export function showPostedMessage(project, message) {
    if (bs.currentProject !== project || bs._loadedProject !== project || !Number.isFinite(message?.id)) return false;
    const last = bs._allMessages.at(-1);
    if (bs._postedRead?.project !== project) bs._postedRead = { project, afterId: last?.id || 0 };
    const had = bs._allMessages.length;
    bs._allMessages = mergeMessages(bs._allMessages, [message]);
    const added = bs._allMessages.length - had;
    bs._totalMessages += added;
    if (added) {
        if (bs._allMessages.at(-1).id === message.id) appendNewMessages(added);
        else renderMessages(bs._allMessages, { keepAnchor: true });
    }
    postedVersion++;
    refreshPosted = true;
    _pollNewMessages();
    return true;
}

export async function _pollNewMessages() {
    const project = bs.currentProject;
    // Wait for the initial page (an after_id=0 poll would fetch the oldest
    // page), and never run two polls at once.
    if (!project || bs._loadedProject !== project) return;
    if (_pollInFlight) { _pollAgain = true; return; }
    _pollInFlight = true;
    const version = postedVersion;
    const catchup = bs._postedRead?.project === project ? bs._postedRead : null;
    refreshPosted = false;
    try {
        // A saved POST may be newer than unseen intervening rows. Read from the
        // cursor before that POST, not its id, and retain this cursor on failure.
        const lastId = catchup ? catchup.afterId : (bs._allMessages.at(-1)?.id || 0);
        const result = await fetchMessages(project, PAGE_SIZE, { after_id: lastId });
        if (bs.currentProject !== project || bs._loadedProject !== project || version !== postedVersion) return;
        if (catchup && bs._postedRead !== catchup) return; // the board loaded again while this read was out: its cursor was for the old page (task #27513)
        // With after_id every returned row is new, even if deletes kept the total flat.
        const fresh = result.messages.filter(m => m.id > lastId);
        if (fresh.length < PAGE_SIZE) {
            // The total should be what was counted plus the new ones; less means messages were deleted (a secret taken down,
            // say), also when one arrived in the same tick. A whole page means more are waiting: counted, checked once caught up.
            if (result.total !== bs._countedTotal + fresh.length) bs._staleRows = true;
            bs._countedTotal = result.total;
        } else {
            bs._countedTotal += fresh.length;
        }
        if (catchup) {
            if (fresh.length === PAGE_SIZE) {
                catchup.afterId = fresh.at(-1).id;
                refreshPosted = true; // more than one page may precede the saved POST
            } else bs._postedRead = null;
        }
        const totalChanged = bs._totalMessages !== result.total;
        bs._totalMessages = result.total;
        const container = document.getElementById('mb-messages');
        if (bs._staleRows && !isSelectMode() && !bs.pendingMessageId && (!container || atLatest(container))) {
            // Rows shown may hold a deleted message: the latest page again. Not while you read higher up, select messages
            // or wait for a search jump; then at a later poll.
            const page = await fetchMessages(project, PAGE_SIZE);
            if (bs.currentProject !== project || bs._loadedProject !== project || version !== postedVersion) return;
            bs._allMessages = page.messages;
            bs._totalMessages = bs._countedTotal = page.total;
            bs._loadedOffset = page.beforeCount;
            bs._staleRows = false;
            renderMessages(bs._allMessages);
            return;
        }
        if (fresh.length > 0) {
            const before = bs._allMessages, known = new Set(before.map(m => m.id));
            const added = fresh.filter(m => !known.has(m.id));
            bs._allMessages = mergeMessages(before, fresh);
            for (const p of applyAskUpdates(bs._allMessages, result.askUpdates)) { const row = container && container.querySelector(`:scope > .mb-message[data-message-id="${Number(p.id)}"]`); if (row) refreshAsk(row, p); } // a Question these answer says so now
            if (added.some(m => m.id < (before.at(-1)?.id || 0))) renderMessages(bs._allMessages, { keepAnchor: true });
            else if (added.length) appendNewMessages(added.length);
            else if (container) updateBoardHeader(container);
        } else if (totalChanged && container && container.querySelector(ROW)) {
            updateBoardHeader(container);
        }
    } catch (e) {
        // Silent fail on poll
    } finally {
        _pollInFlight = false;
        if (refreshPosted || _pollAgain) { _pollAgain = false; _pollNewMessages(); }
    }
}

let _pollCount = 0;

export function startBoardPoll() {
    stopBoardPoll();
    _pollCount = 0;
    _pushRev = undefined;
    // The live feed says when this board's messages moved: read then, not at the next tick (task #27468). The tick stays
    // for a board the feed has no counter for.
    state.onTeamMsgsRev = () => {
        const rev = state.boardMsgsRev?.[bs.currentProject];
        if (!pollTimer || rev === _pushRev || bs._loadedProject !== bs.currentProject || (!platform.isNative && document.hidden)) return;
        _pushRev = rev;
        _pollNewMessages();
    };
    pollTimer = pollEvery(() => {
        if (bs.currentProject && (platform.isNative || !document.hidden)) {
            _pollNewMessages();
            // Refresh subscribers less often (every 30s instead of every 10s)
            _pollCount++;
            if (_pollCount % 3 === 0) {
                loadBoardSubscribers(bs.currentProject);
            }
        }
    }, 10000, { whenHidden: true }); // the native app polls while hidden
}

export function stopBoardPoll() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
}
