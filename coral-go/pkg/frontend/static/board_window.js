import { openNativeDialog } from './modal_chrome.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('board_message_actions.css');
/* The board's windowed message list: loading a page, loading the earlier ones, rendering, prepending, trimming and the header (moved out of message_board.js, #8399; no behaviour change). */
import { importOnce, loadedModule } from './import_once.js';
import { fetchMessages, PAGE_SIZE, mergeMessages } from './board_fetch.js';
import { isBusyStatus, busyRetryingText, machineOf, afterPause } from './overload.js';
import { isCloud, keyLabel, splitKey } from './server_base.js';
import { nameSaveButton, aboutRow, BOARD_SAVE_BUTTON } from './saved_marks.js';
import { renderTaskQueueRun, groupTaskQueueRuns, repeatsNotice } from './board_system_lines.js';
const { threadItems, hasThreads, answersLoaded } = await importOnce('./board_threads.js'); // a part of the board page's group: loaded with it
const { authorLabel } = await importOnce('./board_author.js'); // not a start module since task #22445 moved the row head out of board_table.js
import { getAgentColor, isOperatorId, OPERATOR_ID, escapeAttr, boardMessageColorStyle, escapeHtml, externalMessageBadge, replyWithHtml, hubUserBadge, boardSenderName, askBadge, renderBoardMessageBody } from './utils.js';
let boardLeadName = () => ''; importOnce('./board_members.js').then(m => { boardLeadName = m.boardLeadName; }).catch(() => {}); // not awaited: board_members.js loads the board's own modules, and this one is among them
const { isSelectMode, isSelected } = await importOnce('./board_export.js'); // a part of the board page's group: loaded with it
import { toggleRow, revealRow, sameDay, dayDividerHtml, refreshReplies, countPills } from './board_table.js';
const { rowParts, replyCounts, senderHtml, showsPerson, watchPeople, askLineHtml } = await importOnce('./board_row_head.js'); // the Table view's row head (task #22445): not at start
watchPeople(() => { if (bs._allMessages?.length && document.getElementById('mb-messages')) renderMessages(bs._allMessages, { keepAnchor: true }); }); // who sent what (task #25340): a new person or name draws the rows again
let counted = { of: null, n: 0, by: {} }; // the reply counts of the loaded messages, read again when they change
const repliesTo = id => { const all = bs._allMessages; if (counted.of !== all || counted.n !== all.length) counted = { of: all, n: all.length, by: replyCounts(all) }; return counted.by[id] || 0; };
import { messageTimeHtml } from './message_time.js';
import { messageAttachmentAttrs, messageAttachmentsHtml } from './board_attachments.js';
import { resolveBoardArtifacts } from './board_artifacts.js';
import { scrollBehavior } from './motion.js';
import { isPhoneLayout } from './phone_layout.js';
import { highlightBoard, boardSearchState } from './board_search.js';

import { bs } from './board_state.js';
const { announceArrivals, clearNewPill, noteUnseenMessages } = await importOnce('./board_new_pill.js'); // a part of the board page's group: loaded with it

export async function loadBoardMessages(project) {
    const msgsEl = document.getElementById('mb-messages');
    const empty = document.getElementById('mb-messages-empty');
    if (empty) empty.style.display = 'none';
    // Show loading indicator below any existing messages
    let loadingEl = msgsEl?.querySelector('.loading-indicator');
    if (!loadingEl && msgsEl) {
        loadingEl = document.createElement('div');
        loadingEl.className = 'loading-indicator';
        loadingEl.setAttribute('role', 'listitem');
        loadingEl.textContent = 'Loading messages';
        msgsEl.appendChild(loadingEl);
    }
    bs._loadedProject = null;
    bs._postedRead = null; // a catch-up cursor from before this load points into the old page (task #27513)
    if (msgsEl && msgsEl._mbBoard !== project) { msgsEl._mbNewBoard?.(); msgsEl._mbBoard = project; } // another board: the place read on the last one is not its place, before the box shows it (task #27155)
    clearEarlierFailed(); // a notice about another board's earlier page goes with it
    try {
        const result = await fetchMessages(project, PAGE_SIZE);
        if (bs.currentProject !== project) return;
        if (bs._goneProject === project) return; // the board was deleted while this page of it was on its way: the words stay (#12995)
        bs._loadedProject = project;
        bs._totalMessages = bs._countedTotal = result.total;
        bs._staleRows = false;
        bs._allMessages = result.messages;
        bs._loadedOffset = result.beforeCount;
        renderMessages(bs._allMessages);
    } catch (e) {
        // Refused as busy (#3430): say it is retrying, and load again once the pause is over
        // instead of at the next 10 s poll (which only fetches new messages after a first load).
        if (e && e.resp && isBusyStatus(e.resp.status) && bs.currentProject === project) {
            if (loadingEl) {
                loadingEl.classList.add('mb-busy');
                loadingEl.setAttribute('role', 'status');
                loadingEl.textContent = busyRetryingText(e.resp, { hub: isCloud() });
            }
            let machine = '';
            try { machine = machineOf(new URL(e.resp.url).pathname); } catch { /* same server */ }
            clearTimeout(_boardBusyRetry);
            _boardBusyRetry = afterPause(() => {
                _boardBusyRetry = null;
                if (bs.currentProject === project && bs._loadedProject !== project) loadBoardMessages(project);
            }, machine);
            return;
        }
        if (e.code === 'coral_too_old' && bs.currentProject === project && loadingEl) { loadingEl.textContent = e.message; loadingEl.setAttribute('role', 'status'); }
        console.error('Failed to load board messages:', e);
    }
}

let _boardBusyRetry = null;

let _earlierInFlight = false;

export async function loadEarlierMessages() {
    const project = bs.currentProject;
    if (!project || bs._loadedProject !== project || bs._loadedOffset <= 0 || !bs._allMessages.length || _earlierInFlight) return;
    _earlierInFlight = true;
    setEarlierLoading(true);
    const firstId = bs._allMessages[0].id;
    let result, failed = false;
    try {
        result = await fetchMessages(project, PAGE_SIZE, { before_id: firstId });
    } catch (e) {
        console.error('Failed to load earlier messages:', e);
        failed = true;
    } finally {
        _earlierInFlight = false; // before the render: a search jump that still misses its message loads the next page from it
        setEarlierLoading(false); // the line goes with the load, success or not
    }
    if (failed) { showEarlierFailed(project, loadEarlierMessages); return; } // task #23178: say so, with Retry, where the pill was
    // A trim or a reload while it was out moved the oldest message loaded: this page would leave a gap.
    if (bs.currentProject !== project || !bs._allMessages.length || bs._allMessages[0].id !== firstId) return;
    const had = bs._allMessages.length;
    bs._allMessages = mergeMessages(result.messages, bs._allMessages);
    bs._loadedOffset = result.beforeCount;
    renderMessages(bs._allMessages, { keepAnchor: true, prepended: bs._allMessages.length - had });
    const added = bs._allMessages.length - had;
    sayEarlier(added > 0 ? `${added} earlier message${added === 1 ? '' : 's'} loaded${bs._loadedOffset <= 0 ? '. This is the start of the board' : ''}.` : '');
}

// The board keeps about this many messages in the DOM while you read at the bottom (#4492): a poll appends what is new, and once
// a page more than this has built up the oldest go (they count as not loaded, so scrolling up or "Load earlier" brings them back).
// Nothing is dropped while you read higher up, select messages or wait for a search jump.
const BOARD_KEEP = 300;

export const ROW = ':scope > .mb-message, :scope > .mb-queue-run';

export function isAtBottom(container) {
    return (container.scrollHeight - container.scrollTop - container.clientHeight) < 50;
}

// The Table view lists the newest post first (mock v4, task #22544): its rows are drawn newest to oldest, "load earlier" adds rows at the bottom, a new post arrives at the top and the pin follows the top. The Chat view stays oldest first. The box's class says which is drawn.
export const flipped = c => !!c && c.classList.contains('mb-table');
/** The edge a new post lands on and the pin follows: the top of the Table, the bottom of the Chat. */
export function atLatest(c) { return flipped(c) ? c.scrollTop < 50 : isAtBottom(c); }
export function goLatest(c) { c.scrollTop = flipped(c) ? 0 : c.scrollHeight; }
const nearOlder = (c, px) => flipped(c) ? c.scrollHeight - c.scrollTop - c.clientHeight < px : c.scrollTop < px; // where earlier posts are loaded from
/** Top-level blocks (a message with the replies drawn under it) in the order the box draws them. */
function inDrawOrder(items, c) {
    if (!flipped(c)) return items;
    const blocks = [];
    for (const it of items) { if (it.nested && blocks.length) blocks[blocks.length - 1].push(it); else blocks.push([it]); }
    return blocks.reverse().flat();
}

/** The row at the top edge of the view and how far it sits below it: rows that go in above it (a new post at the Table's top) must not move it. The row under a resting
 * pointer or a finger, when there is one: that is the row being read, and the one a click lands on (task #27101). */
function anchorOf(c) {
    const box = c.getBoundingClientRect();
    const held = rest.key && c.querySelector(`:scope > [data-message-id="${CSS.escape(rest.key)}"], :scope > [data-queue-run="${CSS.escape(rest.key)}"]`);
    if (held?.getClientRects().length) return { id: rest.key, top: held.getBoundingClientRect().top - box.top };
    for (const r of c.querySelectorAll(ROW)) { const b = r.getBoundingClientRect(); if (b.bottom > box.top + 1) return { id: r.dataset.messageId || r.dataset.queueRun, top: b.top - box.top }; }
    return null;
}
function placeAnchor(c, a) {
    const r = c.querySelector(`:scope > [data-message-id="${CSS.escape(String(a.id))}"], :scope > [data-queue-run="${CSS.escape(String(a.id))}"]`);
    if (r) c.scrollTop += r.getBoundingClientRect().top - c.getBoundingClientRect().top - a.top;
}

// Scrolling near the top loads the page before the oldest message shown, as "Load earlier" does. Not the scroll that moving
// keyboard focus onto "Load earlier" makes (the browser scrolls it into view): that is the reader reaching the button, who
// then presses it or not (Frontend's finding on #4492).
/** Earlier messages with nothing to scroll: a box the loaded messages do not fill (short messages, a tall window) never gets a scroll event, so the page before loads without one. */
function fillTop() {
    const c = document.getElementById('mb-messages');
    if (c && c.clientHeight > 0 && bs._loadedOffset > 0 && !_earlierInFlight && !earlierFailed() && c.scrollHeight <= c.clientHeight + 80) loadEarlierMessages();
}

// Task #27101 (Beta Tester 1's walk 3): the Table at its top follows each new post, so with a mouse resting on a post (or a finger down on a phone) rows went in above and
// another post slid under the pointer every ~10 s, and a click opened the wrong one. While a pointer rests on the Table the row under it is held and the pill counts what came
// in; a mouse that leaves, unless the reader scrolled, pressed or used a key meanwhile, puts the list back at its top with the new posts. A lifted finger leaves the place: the
// pill goes to the top.
const rest = { mouse: false, finger: false, key: null, heldTop: false };
const resting = c => flipped(c) && (rest.mouse || rest.finger);
const rowKey = t => { const r = t?.closest?.('.mb-message[data-message-id], .mb-queue-run[data-queue-run]'); return r ? (r.dataset.messageId || r.dataset.queueRun) : null; };
/** At the top with nothing resting the list follows the newest post; with a pointer resting it is held, and noted as held from the top. */
function followsTop(c) {
    if (!atLatest(c)) return false;
    if (!resting(c)) return true;
    rest.heldTop = true;
    return false;
}
function wireRest(container) {
    container.addEventListener('pointerover', e => { if (e.pointerType === 'touch') return; rest.mouse = true; rest.key = rowKey(e.target) ?? rest.key; }, { passive: true });
    container.addEventListener('pointerleave', e => {
        if (e.pointerType === 'touch') return;
        const back = rest.heldTop && rest.mouse;
        rest.mouse = false; rest.key = null; rest.heldTop = false;
        if (back && flipped(container)) { goLatest(container); clearNewPill(); }
    }, { passive: true });
    container.addEventListener('touchstart', e => { rest.finger = true; rest.key = rowKey(e.target); }, { passive: true });
    for (const k of ['touchend', 'touchcancel']) container.addEventListener(k, () => { rest.finger = false; rest.heldTop = false; if (!rest.mouse) rest.key = null; }, { passive: true });
    // the place becomes the reader's own: leaving does not send it back to the top
    for (const k of ['wheel', 'keydown', 'pointerdown']) container.addEventListener(k, () => { rest.heldTop = false; }, { passive: true });
}

function wireBoardScroll(container) {
    if (container._mbScrollWired) return;
    container._mbScrollWired = true;
    wireRest(container);
    let focusScrollUntil = 0;
    container.addEventListener('focusin', (e) => {
        if (e.target.closest?.('.mb-load-earlier')) focusScrollUntil = performance.now() + 300;
    });
    // The newest message stays in view when the box changes height (the keyboard comes up or goes, the composer grows): a box that was at the end is at the end again (#10088); one scrolled up stays where it was.
    // readAt is the row read at the top of the view (task #27155): posts that came in behind another tab (the Table's top) move the pixel, not the row.
    let pinned = atLatest(container), screenTop = container.getBoundingClientRect().top, readTop = container.scrollTop, readAt = null, gone = false;
    container._mbUnpin = () => { pinned = false; }; // a jump to a message (a search hit, a link) is a read higher up: the pin is stale until the scroll event says where the box is, and a resize in that frame must not drag it to the end (#14950)
    container._mbNewBoard = () => { pinned = true; readTop = 0; readAt = null; }; // another board drawn into the box opens at its latest post, not at the place read on the last one (task #27155)
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
        const nextTop = container.getBoundingClientRect().top;
        if (!container.clientHeight) { gone = true; return; } // hidden behind another tab: its top and its place are the ones it had on screen (task #27137)
        if (pinned) goLatest(container);
        else if (gone) { container.scrollTop = readTop; if (readAt) placeAnchor(container, readAt); } // back from another tab: hiding reset the box to its top
        else if (isPhoneLayout()) container.scrollTop += nextTop - screenTop; // folded keyboard chrome moves the list's top; keep the same message at its screen coordinate
        gone = false; screenTop = nextTop;
    }).observe(container);
    // A picture that loads (or fails) late grows its post without resizing the box: a list that was at the latest post goes back to it (task #27242).
    const late = e => { if (e.target?.tagName === 'IMG' && pinned && container.clientHeight) goLatest(container); };
    container.addEventListener('load', late, true); container.addEventListener('error', late, true);
    container.addEventListener('scroll', () => {
        if (!container.clientHeight) return;
        pinned = atLatest(container); readTop = container.scrollTop; readAt = pinned ? null : anchorOf(container);
        if (performance.now() < focusScrollUntil && document.activeElement?.closest?.('.mb-load-earlier')) return;
        if (nearOlder(container, 80) && bs._loadedOffset > 0 && !earlierFailed()) loadEarlierMessages(); // after a failed page, Retry asks again: a scroll does not (Jump to first's own scroll to the first message wiped the notice at once, task #23178)
        if (bs._unseen && atLatest(container)) clearNewPill();
    }, { passive: true });
}

function boardHeaderHtml() {
    // No button and no count (#7762): scrolling near the top loads the page before the oldest message shown. One quiet line above the rows, once the board's first message is the one on screen ("Loading earlier messages\u2026" floats over the box while a page is out: setEarlierLoading).
    if (bs._loadedOffset <= 0 && bs._allMessages.length) return '<div class="mb-earlier-line" role="listitem">Start of the board</div>';
    return '';
}

// Names each row's Save and Delete by its message, so a list of them reads as different buttons. The text is the message's own (untrusted), so it goes in as an attribute value, never as markup.
function nameBoardButtons(root) {
    const rows = root.matches && root.matches('.mb-message') ? [root] : [...(root.querySelectorAll ? root.querySelectorAll('.mb-message') : [])];
    for (const row of rows) {
        const save = row.querySelector('.mb-save-btn');
        if (save) nameSaveButton(save);
        const about = aboutRow(save);
        row.querySelector('.mb-delete-msg-btn')?.setAttribute('aria-label', `Delete the message from ${about}`);
    }
}

// One row: a message, or a collapsed run of task-queue lines. prev is the item before it (grouping by sender).
function renderBoardItem(item, prev) {
    if (item.kind === 'queue') return renderTaskQueueRun(item, formatTime);
    const m = item.m;
    const color = getAgentColor(boardSenderName(m));
    const agent = boardSenderName(m);
    const prevMsg = prev && prev.kind === 'msg' ? prev.m : null;
    const prevAgent = prevMsg ? (boardSenderName(prevMsg)) : null;
    const sameAsPrev = agent === prevAgent && (m.person || '') === (prevMsg?.person || ''); // two people both sent as the Operator are two senders (task #25340)
    const spacing = sameAsPrev && !item.nested ? 'mb-message-grouped' : 'mb-message-first';
    const isLeader = /orchestrator/i.test(agent) || isOperatorId(m.subscriber_id);
    const alignClass = isLeader ? ' board-msg-left' : ' board-msg-right';
    const selectedClass = isSelectMode() && isSelected(m.id) ? ' mb-message-selected' : '';
    const snippet = String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const moreLabel = `Actions for the message from ${agent}, ${formatTime(m.created_at)}${snippet ? `: ${snippet}` : ''}`; // each one names its own message (three at one minute are three names)
    const deleteLabel = `Delete the message from ${agent}, ${formatTime(m.created_at)}`; // names the message: an icon alone has no name
    const parent = m.reply_to ? bs._allMessages[indexOfId(bs._allMessages, m.reply_to)] : null;
    const parts = rowParts(m, { agent, timeHtml: messageTimeHtml(m.created_at), moreLabel, replyName: m.reply_to ? (parent ? (boardSenderName(parent)) : 'an earlier message') : '', self: OPERATOR_ID.toLowerCase(), replies: repliesTo(m.id), server: splitKey(bs.currentProject || '').server, all: bs._allMessages }); // the table's head, actions and flags (board_table.js)
    const checkbox = isSelectMode() ? `<input type="checkbox" class="check mb-select-checkbox" data-msg-id="${Number(m.id)}" ${isSelected(m.id) ? 'checked' : ''} data-on-click="mb-msg-select">` : '';
    return `
        <div class="mb-message ${spacing}${alignClass}${selectedClass}${parts.classes}${item.nested ? ' mb-thread-reply' : ''}"${parts.attrs} role="listitem" data-message-id="${escapeAttr(String(m.id))}"${m.reply_to ? ` data-reply-to="${Number(m.reply_to)}"` : ''}${messageAttachmentAttrs(m)} style="${boardMessageColorStyle(color)}">
            ${parts.toggle}
            <div class="mb-message-header">
                ${checkbox}
                <span class="mb-agent-name">${m.icon ? escapeHtml(m.icon) + ' ' : ''}${senderHtml(m, escapeHtml(authorLabel(m, agent, bs.currentProject || '')), splitKey(bs.currentProject || '').server, bs._allMessages)}</span>
                ${externalMessageBadge(m)}${showsPerson(m, splitKey(bs.currentProject || '').server, bs._allMessages) ? '' : hubUserBadge(m)}${askBadge(m)}
                ${messageTimeHtml(m.created_at)}${loadedModule('./team_pause.js')?.queuedBadge(m) || ''}
                <span class="mb-row-hover"><button type="button" class="btn btn-small" data-on-click="mb-msg-reply" data-msg-id="${Number(m.id)}" data-sender="${escapeAttr(agent)}" aria-label="${escapeAttr('Reply to ' + agent)}">Reply</button><button type="button" class="btn btn-small" data-on-click="mb-msg-copy-link" data-msg-id="${Number(m.id)}">Copy link</button></span>
                ${BOARD_SAVE_BUTTON(bs.currentProject || '', keyLabel(bs.currentProject || ''), String(m.created_at || ''), String(m.job_title || m.subscriber_id || ''))}
                <button class="btn btn-quiet btn-icon btn-xs mb-delete-msg-btn" data-on-click="mb-msg-delete" data-msg-id="${Number(m.id)}" title="Delete message" aria-label="${escapeAttr(deleteLabel)}"><span class="material-icons" aria-hidden="true">delete</span></button>
                <button type="button" class="mb-msg-more ic-more" data-on-click="mb-msg-more" aria-haspopup="dialog" title="Message actions" aria-label="${escapeAttr(moreLabel)}"></button>
            </div>
            ${parts.tagsOpen}
            <div class="mb-message-body" id="mbd-${Number(m.id)}">${renderBoardMessageBody(m, bs.currentProject || '')}</div>
            ${askLineHtml(m, splitKey(bs.currentProject || '').server)}
            ${messageAttachmentsHtml(m)}
            ${replyWithHtml(m)}
            ${parts.actions}
        </div>`;
}

/** On a phone a message's actions are behind one "..." (#7183): a sheet with Save for later (or Remove from saved) and, set apart below it, Delete. The buttons are the message's own (hidden on a phone): the sheet presses them. */
export function openMessageActions(opener) {
    const row = opener.closest('.mb-message'); if (!row) return;
    const messageId = row.dataset.messageId;
    const save = row.querySelector('.mb-save-btn'), del = row.querySelector('.mb-delete-msg-btn');
    const dlg = document.createElement('dialog'); dlg.className = 'mb-actions-sheet'; dlg.setAttribute('aria-labelledby', 'mb-actions-title');
    const message = bs._allMessages.find(m => String(m.id) === String(messageId));
    const title = document.createElement('h3'); title.id = 'mb-actions-title';
    title.textContent = message ? `Message from ${boardSenderName(message)}, ${formatTime(message.created_at)}` : 'Message actions';
    dlg.append(title);
    const item = (cls, text, target) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = text; b.addEventListener('click', () => { dlg.close(); target.click(); }); return b; };
    let chips = []; try { chips = JSON.parse(row.querySelector('[data-chips]')?.dataset.chips || '[]'); } catch { /* no marks */ }
    const taskMark = chips.find(c => c.k === 'task'); // Open task is the first item (task #22860): an opened row at a mouse has no footer to hold it
    if (taskMark) { const go = document.createElement('button'); go.type = 'button'; go.hidden = true; go.setAttribute('data-on-click', 'mb-task-open'); go.setAttribute('data-task-id', String(taskMark.t).replace('#', '')); row.append(go); dlg.addEventListener('close', () => go.remove()); dlg.append(item('btn mb-actions-item', `Open task ${taskMark.t}`, go)); }
    if (save) dlg.append(item('btn mb-actions-item', save.getAttribute('aria-pressed') === 'true' ? 'Remove from saved' : 'Save for later', save));
    const select = opener.closest('.mb-table') && !isSelectMode() ? document.getElementById('mb-select-btn') : null; // the table's More holds Select too
    if (select) dlg.append(item('btn mb-actions-item', 'Select messages', select));
    if (del) { const apart = document.createElement('div'); apart.className = 'mb-actions-apart'; apart.append(item('btn mb-actions-item mb-actions-danger', 'Delete message', del)); dlg.append(apart); }
    const close = document.createElement('button'); close.type = 'button'; close.className = 'btn mb-actions-item'; close.textContent = 'Close'; close.addEventListener('click', () => dlg.close());
    dlg.append(close); const nativeClosed = () => { const back = opener.isConnected ? opener : document.querySelector(`.mb-message[data-message-id="${CSS.escape(String(messageId))}"] .mb-row-more, .mb-message[data-message-id="${CSS.escape(String(messageId))}"] .mb-msg-more`); if (back) back.focus(); }; // the list may have been drawn again (a save marks the row): the same message's button gets the focus
    openNativeDialog({ dialog: dlg, backdrop: false, onClose: nativeClosed });
    dlg.querySelector('.mb-actions-item')?.focus();
}

// Where messages[i] is in the list, searching from the end (new rows are at the end).
function indexOfId(messages, id) {
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].id === id) return i;
    return -1;
}

// A row's first message id: a message row's own, a task-queue run's first line.
function rowFirstId(row) {
    return Number(row.classList.contains('mb-queue-run') ? row.dataset.queueRun : row.dataset.messageId);
}

// "Load earlier" (and a search jump's older pages) draws only the rows the page adds, in one batch above the rows shown (#4638): every older page used to
// draw the whole board again, which cost more with each page (a board of 700 took over a second in UX's run). The rows shown stay as they are, with the focus
// and what the reader opened; the first of them follows the new rows' last for grouping. Returns false (and the caller draws it all) when the rows shown are not
// the loaded messages after the page, in select mode, or when a task-queue run could join across the page's edge.
function prependEarlier(container, count) {
    const down = flipped(container); // the Table: the oldest row shown is the last, and the earlier rows go below it
    const rowsShown = down ? [...container.querySelectorAll(ROW)] : null;
    const first = down ? rowsShown[rowsShown.length - 1] : container.querySelector(ROW);
    if (!first || isSelectMode() || first.classList.contains('mb-queue-run') || container.querySelector(':scope > .empty-state, :scope > .loading-indicator')) return false;
    if (!bs._allMessages[count] || bs._allMessages[count].id !== rowFirstId(first)) return false;
    const items = groupTaskQueueRuns(bs._allMessages.slice(0, count + 1), true, bs._allMessages); // with the first message shown, to see what it would join
    const tail = items[items.length - 1];
    if (tail.kind !== 'msg' || tail.m.id !== bs._allMessages[count].id) return false;
    if (repeatsNotice(bs._allMessages, count)) return false; // a row shown now reads reminder (#27226)
    const fresh = items.slice(0, -1);
    const tmp = document.createElement('template');
    const drawn = fresh.map((item, i) => renderBoardItem(item, i > 0 ? fresh[i - 1] : null));
    tmp.innerHTML = (down ? drawn.reverse() : drawn).join('');
    const added = [...tmp.content.children];
    const prev = fresh[fresh.length - 1];
    const grouped = !!prev && prev.kind === 'msg' && boardSenderName(prev.m) === boardSenderName(tail.m);
    first.className = first.className.replace(/mb-message-(first|grouped)/, grouped ? 'mb-message-grouped' : 'mb-message-first'); // in place: the same class order as a whole render
    if (down) first.after(tmp.content);
    else {
        const lead = first.previousElementSibling && first.previousElementSibling.classList.contains('mb-day') ? first.previousElementSibling : first; // the day line above the first row stays above the new rows
        lead.before(tmp.content);
    }
    for (const el of added) { nameBoardButtons(el); resolveBoardArtifacts(el, splitKey(bs.currentProject || '').server, bs.currentProject || ''); }
    updateBoardHeader(container);
    return true; // (renderMessages draws the day dividers after it)
}

// The jump's landing: the message in the middle of the board with the focus on it (Save for Later's jump and the search's, #4510, #4771); the one before it loses its mark.
/** instant: the jump came after pages were loaded above it (the rows moved under it, a smooth scroll would be cut short by the page's own scroll adjustments, and a row near the top loads one more page): it lands at once. */
async function revealMessage(target, instant = false) {
    const original = target, id = target.dataset.messageId;
    while (target.matches('.mb-table > .mb-thread-reply')) { const parent = target.parentElement.querySelector(`:scope > .mb-message[data-message-id="${CSS.escape(target.dataset.replyTo)}"]`); if (!parent) break; target = parent; } // the Table view reads a reply inside its message (mock v4): a jump to it opens that message
    if (original !== target) toggleRow(original, false);
    document.getElementById('mb-messages')?._mbUnpin?.();
    for (const old of document.querySelectorAll('#mb-messages .chat-search-target')) if (old !== target) old.classList.remove('chat-search-target');
    const run = target.closest('details');
    if (run) run.open = true; // a task-queue line inside a collapsed row
    if (target.classList.contains('mb-message')) await toggleRow(target, true);
    if (!target.isConnected) return;
    target = target.querySelector(`.mb-row-reply[data-message-id="${CSS.escape(id || '')}"]`) || target;
    if (target.querySelector(':scope > .mb-row-reply-words.is-clamped')) target.querySelector(':scope > .mb-row-reply-more')?.click();
    highlightBoard(document.getElementById('mb-messages')); // a jump (a search hit, a saved message, a link) lands on the whole message
    target.classList.add('chat-search-target');
    const inTable = !!target.closest('.mb-table');
    if (inTable) revealRow(target, instant ? 'auto' : scrollBehavior());
    else target.scrollIntoView({ block: 'center', behavior: instant ? 'auto' : scrollBehavior() });
    target.setAttribute('tabindex', '-1'); // the focus goes to the message
    target.focus({ preventScroll: true });
    keepInView(target, instant, inTable ? () => revealRow(target, 'auto') : null); // a table row is placed under its sticky head by revealRow, and put back the same way
}

// The jump scrolls to its message once; rows and counts that arrive a moment later (an older page, an opened thread, day dividers) move it away, and on a slow machine the smooth scroll is still on its way when they do (#14881: the match
// was marked and focused and out of view). After a jump the message is looked at again when the list's size changes and once more when the scroll has settled, and put back in view if it is not, until the person takes over (a wheel, a touch,
// a key or a press in the list) or three seconds have passed.
function keepInView(target, instant, place) {
    const box = target.closest('#mb-messages');
    if (!box) return;
    box._keepOff?.(); // one watch at a time: a newer jump replaces the older
    let timer = 0, ended = false, ro = null;
    const inView = () => { const a = target.getBoundingClientRect(), b = box.getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1 || a.height > b.height && a.top <= b.top + 1 && a.bottom >= b.bottom - 1; };
    const look = () => { if (ended) return; if (!target.isConnected || !target.classList.contains('chat-search-target')) return end(); if (!inView()) { if (place) place(); else target.scrollIntoView({ block: 'center', behavior: 'auto' }); } };
    const later = ms => { clearTimeout(timer); timer = setTimeout(look, ms); };
    const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
    function end() { if (ended) return; ended = true; clearTimeout(timer); clearTimeout(stop); ro?.disconnect(); for (const e of events) box.removeEventListener(e, end, true); if (box._keepOff === end) box._keepOff = null; }
    const stop = setTimeout(end, 3000);
    for (const e of events) box.addEventListener(e, end, { capture: true, passive: true });
    if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(() => later(60)); for (const el of [box, ...box.children]) ro.observe(el); }
    box._keepOff = end;
    later(instant ? 60 : 500); // a smooth scroll is on its way: looked at once it has had time to land
    if (typeof box.addEventListener === 'function') box.addEventListener('scrollend', () => later(0), { once: true });
}

/** Go to a message of the board, loading the older pages until it is there (the board's own jump; the search's matches use it). */
export function focusMessageById(id) {
    const container = document.getElementById('mb-messages');
    const target = container && container.querySelector(`[data-message-id="${CSS.escape(String(id))}"]`);
    if (target) { revealMessage(target); highlightBoard(container); return; }
    bs.pendingMessageId = String(id);
    loadToPending();
}

/** A jump to a message that is not loaded: the older pages are fetched until it is in, and the board is drawn once, where the draw finds and reveals it. Drawn page by page,
 *  every draw went over every row loaded, and on a slow machine a jump 1,700 messages back was still loading after 30 s (task #23834). A message that is gone stops the fetch where it would be. */
function loadToPending() {
    const want = Number(bs.pendingMessageId);
    if (!Number.isFinite(want)) return;
    loadOlderThenDraw(older => older[0].id <= want, loadToPending);
}

/** Fetches older pages until `enough(loaded)` says so or the board's first message is in, then merges them and draws the board once. `retry` is what the failed-page notice's Retry runs. */
async function loadOlderThenDraw(enough, retry) {
    const project = bs.currentProject;
    for (let guard = 0; _earlierInFlight && guard < 200; guard++) await new Promise(r => setTimeout(r, 50)); // a page already on its way lands first
    if (!project || bs.currentProject !== project || bs._loadedProject !== project || bs._loadedOffset <= 0 || !bs._allMessages.length || _earlierInFlight || enough(bs._allMessages)) return;
    _earlierInFlight = true;
    const of = bs._loadedOffset;
    setEarlierLoading(true, 0, of);
    let older = bs._allMessages, offset = bs._loadedOffset, failed = false;
    try {
        for (let guard = 0; offset > 0 && !enough(older) && guard < 400; guard++) {
            const result = await fetchMessages(project, PAGE_SIZE, { before_id: older[0].id });
            if (bs.currentProject !== project) return;
            const merged = mergeMessages(result.messages, older);
            if (merged.length <= older.length) break; // no progress: stop rather than ask again
            older = merged; offset = result.beforeCount;
            if (offset > 0) setEarlierLoading(true, Math.max(0, of - offset), of);
        }
    } catch (e) {
        console.error('Failed to load earlier messages:', e);
        failed = true; // the pages that came are still drawn below; the notice says the rest did not come (task #23178)
    } finally {
        _earlierInFlight = false;
        setEarlierLoading(false);
    }
    if (bs.currentProject !== project || bs._loadedProject !== project) return;
    // A poll or a trim while the pages were out changed the newest end only: what was fetched runs from the first message to where the loaded ones began, so the merge has no gap.
    const had = bs._allMessages.length;
    bs._allMessages = mergeMessages(older, bs._allMessages);
    bs._loadedOffset = offset;
    const added = bs._allMessages.length - had;
    if (added > 0) renderMessages(bs._allMessages, { keepAnchor: true, prepended: added });
    sayEarlier(added > 0 ? `${added} earlier message${added === 1 ? '' : 's'} loaded${offset <= 0 ? '. This is the start of the board' : ''}.` : '');
    if (failed) showEarlierFailed(project, retry);
}

/** "First": every older page is loaded, and the board is at its first message. The pages are fetched first and the board is drawn once: drawn page by page, a board with
 *  replies (no prepend: a whole draw) drew every loaded row again for each page, and after a trim to the latest 300 (#4492) a 2,000-message board took 15 s (task #23113). */
export async function jumpToFirst() {
    const container = document.getElementById('mb-messages');
    if (!container) return;
    await loadOlderThenDraw(() => false, jumpToFirst);
    const rows = [...container.querySelectorAll(ROW)];
    container.scrollTop = flipped(container) ? container.scrollHeight : 0; // the Table's oldest post is its last row
    const first = flipped(container) ? rows[rows.length - 1] : rows[0];
    if (first) { first.setAttribute('tabindex', '-1'); first.focus({ preventScroll: true }); }
}

/** The day dividers: one above the first row of each day, kept in step with the rows after every draw, append, prepend and trim (a divider is no row: nothing else counts it). */
function syncDays(container) {
    const at = new Map(bs._allMessages.map(m => [String(m.id), m.created_at]));
    const rows = [...container.querySelectorAll(ROW)];
    let prev = null;
    for (const row of rows) {
        if (row.classList.contains('mb-thread-reply')) { row.previousElementSibling?.classList.contains('mb-day') && row.previousElementSibling.remove(); continue; } // a reply sits under its message, in that message's day
        const when = at.get(String(rowFirstId(row)));
        const key = when ? new Date(when).toDateString() : null;
        const lead = row.previousElementSibling && row.previousElementSibling.classList.contains('mb-day') ? row.previousElementSibling : null;
        const wants = !!key && (prev === null || !sameDay(prev, when));
        if (wants && !(lead && lead.dataset.day === key)) {
            lead?.remove();
            row.insertAdjacentHTML('beforebegin', dayDividerHtml(when));
        } else if (!wants && lead) lead.remove();
        if (key) prev = when;
    }
    for (const d of container.querySelectorAll(':scope > .mb-day')) if (!d.nextElementSibling || !d.nextElementSibling.matches('.mb-message, .mb-queue-run')) d.remove();
}

export function renderMessages(messages, { keepAnchor = false, prepended = 0 } = {}) {
    const container = document.getElementById('mb-messages');
    wireBoardScroll(container);
    if (!messages.length) {
        // An empty board has one next step (#11336): ask its lead to plan the first task; the box gets the start of the message and the focus.
        const wrap = document.createElement('div'); wrap.className = 'empty-state mb-empty-board'; wrap.setAttribute('role', 'listitem'); // the messages box is a list: its one notice is an item
        const text = document.createElement('p'); text.textContent = 'No messages on the board yet. Agents post here as they work, and they call you the Operator.';
        const lead = boardLeadName(), ask = document.createElement('button');
        ask.type = 'button'; ask.className = 'btn btn-small mb-empty-ask'; ask.textContent = lead ? `Ask ${lead} to plan the first task` : 'Write the first message';
        ask.addEventListener('click', () => { const box = document.getElementById('mb-post-input'), who = boardLeadName(); if (!box) return; box.value = who ? `@${who} Please plan the first task for this team: ` : ''; box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); box.setSelectionRange(box.value.length, box.value.length); });
        wrap.append(text, ask); container.replaceChildren(wrap);
        return;
    }
    // Save scroll position before replacing content
    const prevScrollTop = container.scrollTop;
    const prevScrollHeight = container.scrollHeight;
    const wasAtBottom = followsTop(container) || (!flipped(container) && atLatest(container));
    const anchor = flipped(container) && !wasAtBottom ? anchorOf(container) : null;
    // "Load earlier" pressed from the keyboard is drawn again with the list: focus goes to the new one (UX on #4492).
    const earlierFocused = !!document.activeElement?.closest?.('#mb-messages > .mb-load-earlier');

    // Runs of task-queue lines are one collapsed row (#3343), except in select mode.
    if (!(prepended > 0 && !hasThreads(messages) && prependEarlier(container, prepended))) {
        const items = threadItems(groupTaskQueueRuns(messages, !isSelectMode()));
        const html = new Map(items.map((item, i) => [item, renderBoardItem(item, i > 0 ? items[i - 1] : null)])); // each grouped with the post before it in time, then drawn in the box's order
        const drawn = flipped(container) ? inDrawOrder(items, container).map(it => html.get(it)).join('') + boardHeaderHtml() : boardHeaderHtml() + items.map(it => html.get(it)).join('');
        container.innerHTML = drawn;
        nameBoardButtons(container);
        resolveBoardArtifacts(container, splitKey(bs.currentProject || '').server, bs.currentProject || '');
    }
    syncDays(container); countPills(container);
    refreshReplies(container);
    loadedModule('./board_quick_reply.js')?.mount(container);
    if (earlierFocused) {
        // The button again, or with every message loaded the count line, so focus doesn't drop to the page.
        const next = container.querySelector(':scope > .mb-load-earlier button');
        if (next) next.focus({ preventScroll: true });
        else {
            const count = container.querySelector(':scope > .mb-message-count');
            if (count) { count.tabIndex = -1; count.focus({ preventScroll: true }); }
            else { container.tabIndex = -1; container.focus({ preventScroll: true }); } // every message is loaded and the count line is gone (#5991)
        }
    }
    if (bs.pendingMessageId) {
        const target = container.querySelector(`[data-message-id="${CSS.escape(bs.pendingMessageId)}"]`);
        if (target) {
            revealMessage(target, true);
            bs.pendingMessageId = null;
            highlightBoard(container);
            return; // the jump decides the scroll position
        } else if (bs._loadedOffset > 0) {
            // Search hits may be older than the initial latest page: the pages up to it are fetched, then drawn once (task #23834).
            loadToPending();
        }
    }
    // An older page can introduce the parent after a search already opened its reply.
    // Transfer that open state to the visible thread once, retaining the hit's ID.
    const search = boardSearchState(), id = search.ids[search.index], hit = id ? container.querySelector(`:scope > .mb-message[data-message-id="${CSS.escape(String(id))}"]`) : null;
    if (hit?.matches('.mb-thread-reply.mb-open')) { revealMessage(hit, true); return; }
    highlightBoard(container);
    if (keepAnchor) {
        // Older messages went in above (the Table: below, where the reader's place does not move): what you were reading stays where it was.
        container.scrollTop = flipped(container) ? prevScrollTop : prevScrollTop + (container.scrollHeight - prevScrollHeight);
    } else if (wasAtBottom) {
        goLatest(container);
    } else if (anchor) {
        placeAnchor(container, anchor);
    } else {
        container.scrollTop = prevScrollTop;
    }
    fillTop();
}

// A poll's new messages (already merged into _allMessages) go in after the rows shown (#4492): message rows already shown are
// left as they are, and only a task-queue run at the end is drawn again, since the new lines can extend it. Falls back to a whole
// render when the rows shown don't match the loaded messages.
export function appendNewMessages(count) {
    const container = document.getElementById('mb-messages');
    const up = flipped(container); // the Table: the newest row is the first, and a new post goes above it
    announceArrivals(bs._allMessages.slice(-count), atLatest(container)); // (a board read higher up is told by the pill below instead)
    const rows = container.querySelectorAll(ROW);
    const last = up ? rows[0] : rows[rows.length - 1]; // the newest row shown
    const lastIdx = last ? indexOfId(bs._allMessages, rowFirstId(last)) : -1;
    if (!last || last.classList.contains('mb-thread-reply') || answersLoaded(bs._allMessages, count) || lastIdx < 0 || lastIdx >= bs._allMessages.length - count || container.querySelector(':scope > .empty-state, :scope > .loading-indicator')) {
        renderMessages(bs._allMessages);
        return;
    }
    const wasAtBottom = up ? followsTop(container) : atLatest(container);
    const anchor = up && !wasAtBottom ? anchorOf(container) : null; // rows go in above what is being read: found again by position (the browser's own scroll anchoring may already have kept it)
    const collapse = !isSelectMode();
    let start, prev, replace = null;
    if (last.classList.contains('mb-queue-run') && collapse) {
        start = lastIdx; // the run is drawn again with the new lines it gains
        replace = last;
        const before = rows.length > 1 ? rows[up ? 1 : rows.length - 2] : null;
        prev = before && before.classList.contains('mb-message') ? { kind: 'msg', m: bs._allMessages[indexOfId(bs._allMessages, rowFirstId(before))] } : null;
        if (prev && !prev.m) prev = null;
    } else {
        start = lastIdx + 1; // a message row: kept, and the new rows group with it
        prev = { kind: 'msg', m: bs._allMessages[lastIdx] };
    }
    const shown = new Set([...container.querySelectorAll('[data-message-id]')].filter(e => !replace?.contains(e)).map(e => Number(e.dataset.messageId))); // a reply is drawn under its message, away from its place in time (#17644): a message that has a row is not drawn again
    const items = groupTaskQueueRuns(bs._allMessages.slice(start).filter(m => !shown.has(Number(m.id))), collapse, bs._allMessages);
    const tmp = document.createElement('template');
    const drawn = items.map((item, i) => renderBoardItem(item, i > 0 ? items[i - 1] : prev));
    tmp.innerHTML = (up ? drawn.reverse() : drawn).join('');
    const added = [...tmp.content.children];
    if (replace) replace.replaceWith(tmp.content); else if (up) container.prepend(tmp.content); else container.appendChild(tmp.content);
    for (const el of added) { nameBoardButtons(el); resolveBoardArtifacts(el, splitKey(bs.currentProject || '').server, bs.currentProject || ''); }
    if (wasAtBottom) trimBoardWindow(container);
    syncDays(container); countPills(container);
    refreshReplies(container);
    loadedModule('./board_quick_reply.js')?.mount(container);
    updateBoardHeader(container);
    highlightBoard(container);
    if (wasAtBottom) goLatest(container);
    else {
        if (anchor) placeAnchor(container, anchor);
        noteUnseenMessages(count);
    }
}

// Drops the oldest loaded messages beyond BOARD_KEEP, and their rows, once a page more has built up (see BOARD_KEEP).
function trimBoardWindow(container) {
    if (isSelectMode() || bs.pendingMessageId || bs._allMessages.length <= BOARD_KEEP + PAGE_SIZE) return;
    const drop = bs._allMessages.length - BOARD_KEEP;
    const firstKept = bs._allMessages[drop].id;
    // The message a search or Save for Later jump just landed on is kept: the jump's smooth scroll may not have left the bottom yet when a poll comes.
    const target = container.querySelector(':scope .chat-search-target');
    if (target && Number(target.dataset.messageId) < firstKept) return;
    bs._allMessages = bs._allMessages.slice(drop);
    bs._loadedOffset += drop;
    const oldestFirst = [...container.querySelectorAll(ROW)];
    if (flipped(container)) oldestFirst.reverse(); // the Table draws the oldest last
    for (const row of oldestFirst) {
        if (row.classList.contains('mb-queue-run')) {
            const lines = [...row.querySelectorAll('.mb-queue-line')].map(l => Number(l.dataset.messageId));
            if (lines[lines.length - 1] < firstKept) { row.remove(); continue; }
            if (lines[0] < firstKept) { // a run across the cut: drawn again from its first kept line
                const run = groupTaskQueueRuns(bs._allMessages.slice(0, lines.filter(id => id >= firstKept).length), true, bs._allMessages)[0];
                const tmp = document.createElement('template');
                tmp.innerHTML = renderBoardItem(run, null);
                row.replaceWith(tmp.content);
            }
            break;
        }
        if (rowFirstId(row) < firstKept) { row.remove(); continue; }
        // The first message shown starts its group: there is no row above it now.
        row.classList.replace('mb-message-grouped', 'mb-message-first');
        break;
    }
    for (const row of container.querySelectorAll(ROW)) if (!row.classList.contains('mb-queue-run') && rowFirstId(row) < firstKept) row.remove(); // a thread draws a reply away from its place in time: an old message can be below a newer row
}

// The quiet line above the rows ("Loading earlier messages\u2026", "Start of the board"), after a poll or a load changed it: its text changes in place, and it goes in or out only when it has something to say.
export function updateBoardHeader(container) {
    const tmp = document.createElement('template');
    tmp.innerHTML = boardHeaderHtml();
    const fresh = tmp.content.querySelector('.mb-earlier-line');
    const line = container.querySelector(':scope > .mb-earlier-line');
    if (line && !fresh) line.remove();
    else if (line) { if (line.outerHTML !== fresh.outerHTML) line.replaceWith(fresh); }
    else if (fresh) { if (flipped(container)) container.append(fresh); else container.prepend(fresh); } // the Table ends with its first post: the line is below the rows
}

/** "Loading earlier messages\u2026" over the top of the box while a page is out: it takes no room, so the rows do not move when it comes and goes. Jump to first, which fetches
 *  every page before it draws, gives a count ("\u2026 150 of 1,731", task #23166) so a long board shows it is getting there; the screen reader hears the start and the end only. */
function setEarlierLoading(on, loaded = 0, of = 0) {
    const el = document.getElementById('mb-earlier-loading');
    if (el) {
        if (el.classList.contains('mb-earlier-failed')) { el.classList.remove('mb-earlier-failed'); el.setAttribute('aria-hidden', 'true'); el.textContent = ''; }
        const text = 'Loading earlier messages\u2026' + (on && of > 0 ? ` ${loaded.toLocaleString()} of ${of.toLocaleString()}` : '');
        if (el.textContent !== text) el.textContent = text;
        if (el.hidden === on) el.hidden = !on;
    }
    if (on && !loaded) sayEarlier('Loading earlier messages\u2026');
}

/** An earlier page that did not come (task #23178): one plain line with Retry in the pill's spot, instead of only a console error. It floats like the pill, so nothing moves;
 *  it takes clicks and is read out, and it goes when Retry (or a search jump) starts the next load or another board is opened; a scroll does not ask again while it shows. */
function showEarlierFailed(project, retry) {
    const el = document.getElementById('mb-earlier-loading');
    if (!el || bs.currentProject !== project) return;
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn btn-small mb-earlier-retry'; btn.textContent = 'Retry';
    btn.setAttribute('aria-label', 'Retry loading earlier messages');
    btn.addEventListener('click', () => { if (bs.currentProject === project) retry(); else clearEarlierFailed(); });
    // The words are said once, by the status line; on the notice they are for the eye, and Retry carries its own name (task #23188: a reader heard them twice).
    const words = document.createElement('span'); words.textContent = 'Couldn\u2019t load earlier messages.'; words.setAttribute('aria-hidden', 'true');
    const c = document.getElementById('mb-messages'), atEdge = !!c && nearOlder(c, 4);
    el.classList.add('mb-earlier-failed'); el.removeAttribute('aria-hidden');
    el.replaceChildren(words, btn);
    el.hidden = false;
    // The box makes room at that end while it shows (board_message_actions.css), so the post it would cover can be scrolled clear of it; a reader at that end is
    // taken to it, so the first post and its Reply are in sight (task #23188). The scroll does not ask again: the notice is up (earlierFailed).
    if (atEdge) c.scrollTop = flipped(c) ? c.scrollHeight : 0;
    sayEarlier('Couldn\u2019t load earlier messages.');
}

const earlierFailed = () => !!document.getElementById('mb-earlier-loading')?.classList.contains('mb-earlier-failed');

function clearEarlierFailed() {
    if (document.getElementById('mb-earlier-loading')?.classList.contains('mb-earlier-failed')) setEarlierLoading(false);
}

/** What the screen reader hears when earlier messages are added (a status, not a focus move). */
function sayEarlier(text) {
    const el = document.getElementById('mb-earlier-status');
    if (el && el.textContent !== text) el.textContent = text;
}

// The time of a message today, the date and time of an older one: the date said nothing on a board that is read the day it is written (#5991).
export function formatTime(iso) {
    try {
        const d = new Date(iso);
        if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        return d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
        return iso;
    }
}
