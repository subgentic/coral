import { reasonOf } from './request_json.js';
import { fetchAllBoardMessages, fetchAllHistory, fetchAllLiveChat, fetchProjects } from './board_fetch.js';
import { emptyState } from './dom_write.js';
import { escapeAttr, escapeHtml, showView, OPERATOR_ID, showToast } from './utils.js';
import { importOnce } from './import_once.js';
import { note } from './nav.js';
import { killLiveTeam, dropKilledRows } from './kill_live.js';
import { keyLabel, splitKey, hasBoardLabel, boardFetch, noteBoardLabel, inTeam } from './server_base.js';
import { loadStyles } from './lazy_styles.js';
import { agentWords } from './agent_words.js';
import { state } from './state.js';
import { initGrowingTextarea } from './growing_textarea.js';
import { mountBoardSearch, resetBoardSearch, highlightBoard } from './board_search.js';
import { applyView, setAllRows, forgetOpenRows, watchFold, boardView, mountTableTools, saveBoardView, onRowActions, countPills } from './board_table.js';
import { openTask } from './task_navigation.js';
import { launchBlockedReason } from './hub_access.js';
import { registerActions, textOf, withId } from './actions.js';
import { bs } from './board_state.js';
import './goals_adapter.js'; // the Goals view (goals_view.js) is lazy and imports only what loads at startup (import_hygiene): its two small helpers load here (#7113)
import './goal_words.js';
loadStyles('short_screen.css'); // what a short window needs (200% zoom), once
// The board page's group (bundle_lazy.go): these load with it, and the page's other files import only what loads at startup
const { keepGap } = await importOnce('./keep_gap.js'); // the box pushes the messages up as it grows (#15401)
const BX = await importOnce('./board_export.js'); // a part of the board page's group: loaded with it
const { doExportBoard, toggleMessageSelect, selectAllMessages, selectNoneMessages, cancelSelectMode, exportSelectedAsMarkdown, resetSelection, connectBoard, hideExportBoardModal } = BX;
const { attachMentionList, loadBoardSubscribers, subscribeDashboard } = await importOnce('./board_members.js');
const { confirmDeleteBoardMessage, copyMessageLink, loadPausedState, loadSleepState, toggleBoardPause } = await importOnce('./board_controls.js');
const { clearNewPill, jumpToLatest } = await importOnce('./board_new_pill.js');
const { focusMessageById, formatTime, atLatest, goLatest, jumpToFirst, loadBoardMessages, loadEarlierMessages, openMessageActions, renderMessages } = await importOnce('./board_window.js');
const { _pollNewMessages, startBoardPoll, stopBoardPoll } = await importOnce('./board_poll.js');
const { replyToMessage, postBoardMessage, postEvent, mountBoardPictures } = await importOnce('./board_composer.js');
importOnce('./board_quick_reply.js');
export { fetchAllBoardMessages, fetchAllHistory, fetchAllLiveChat } from './board_fetch.js';
// the moved exports, still importable from here
export const { showExportBoardModal, toggleSelectMode } = BX;
export { postEvent, jumpToLatest, doExportBoard, toggleMessageSelect, selectAllMessages, selectNoneMessages, cancelSelectMode, exportSelectedAsMarkdown, postBoardMessage, toggleBoardPause };
/* Message Board: project list, messages, subscribers, posting */

// ── Sidebar rendering ────────────────────────────────────────────────────

async function loadBoardProjects() {
    try {
        const projects = await fetchProjects();
        renderBoardSidebar(projects);
        const badge = document.getElementById('messageboard-count');
        if (badge) badge.textContent = String(projects.length);
    } catch (e) {
        console.error('Failed to load board teams:', e);
    }
}

function renderBoardSidebar(projects) {
    const list = document.getElementById('messageboard-sidebar-list');
    if (!list) return;
    if (!projects.length) {
        emptyState(list, projects.updates?.join('. ') || 'No teams', 'empty-state empty-state-tight', 'li');
        return;
    }
    list.innerHTML = projects.map(p => {
        const active = bs.currentProject === p.project ? 'active' : '';
        return `<li class="session-list-item ${escapeAttr(active)}" data-on-click="mb-project" data-project="${escapeAttr(p.project)}"><button type="button" class="row-btn"${active ? ' aria-current="true"' : ''}>
            <span class="session-name">${escapeHtml(keyLabel(p.project))}</span>
            <span class="mb-project-count">${p.message_count} msgs</span>
        </button></li>`;
    }).join('');
}

// ── View switching ───────────────────────────────────────────────────────

/** A board's page is its team page's Messages tab (#8061): every link to a board (a chat, a message, a saved message, a list's row) opens it there, at /team/<team>/messages, and a message anchors where it is. */
export function selectBoardProject(project, messageId = null, { backTo = null } = {}) {
    if (!project) return;
    window.switchNavTab?.('agents', { fromHistory: true }); // the team page lives under Agents; it writes its own address
    importOnce('./team_page.js').then(m => m.openTeamPage(project, { tab: 'messages', item: messageId != null ? Number(messageId) : 0, ...(backTo ? { backTo } : {}) }));
}

/** The team page's Messages tab (#7453): the board's own column (#mb-board: the search bar, the messages, the composer) moved into `host`, and the board loaded and polled as on the board page. leaveBoardPage puts the column back and stops the poll. */
let _boardHome = null;
export function showBoardInPage(project, host, messageId = null, words = '') {
    const board = document.getElementById('mb-board');
    if (!board || !host) return;
    if (board.parentElement !== host) { _boardHome = { parent: board.parentElement, next: board.nextSibling }; host.append(board); }
    const again = bs.currentProject === project && bs._loadedProject === project;
    bs.currentProject = project;
    state.boardPageProject = project;
    state.currentBoardServer = splitKey(project).server;
    board.style.display = 'flex'; // display-ok: #mb-board is shown and hidden this way everywhere else in this file
    initGrowingTextarea(document.getElementById('mb-post-input'));
    keepGap(document.querySelector('.mb-messages-scroll'), document.getElementById('mb-post-input')); // the box pushes the messages up as it grows (#15401)
    attachMentionList();
    if (!hasBoardLabel(project)) {
        boardFetch(project, '').then(r => (r.ok ? r.json() : null)).then(d => {
            if (d && typeof d.board_label === 'string') noteBoardLabel(splitKey(project).server, splitKey(project).name, d.board_label);
        }).catch(() => {});
    }
    nameComposerForPage(true);
    if (words) resetBoardSearch(); // a new search, without the From or dates of the last one
    mountBoardSearch(document.getElementById('mb-tools'), project, SEARCH_HOOKS);
    if (bs._goneProject && bs._goneProject !== project) bs._goneProject = null;
    subscribeDashboard(project).then(r => { // a team deleted elsewhere is not started again by this page (#12995): stop polling and say so
        if (r !== 'gone') { // the board is back (an agent joined it): the words go at once, not at the next poll, and the board loads and is polled as usual
            if (bs._goneProject === project) { bs._goneProject = null; if (bs.currentProject === project) { loadBoardMessages(project); startBoardPoll(); } }
            return;
        }
        if (bs.currentProject !== project) return;
        bs._goneProject = project;
        stopBoardPoll();
        const box = document.getElementById('mb-messages');
        if (box) box.textContent = 'This team was deleted.';
    });
    loadPausedState(project, false); // Initial state sync should not announce a change.
    loadSleepState(project);
    syncBoardDeleteButton(project);
    if (messageId != null || words) showAllRows(); // the Questions or Mentions me pill left on would hide the message asked for
    applyBoardTable(project);
    mountBoardPictures(project);
    if (!again) { clearNewPill(); bs.pendingMessageId = messageId != null ? String(messageId) : null; loadBoardMessages(project); }
    else if (messageId != null) focusMessageById(messageId); // a link to a message of the board already on screen
    if (words) { // "See all messages" of the search box (Cmd+K, task #26958): the words typed into the board's own search
        const box = document.querySelector('#mb-tools .list-bar-search');
        if (box) { box.value = words; box.dispatchEvent(new Event('input', { bubbles: true })); }
    }
    loadBoardSubscribers(project);
    startBoardPoll();
}

/** On the team page the composer is "Message the team" and its button "Send" (UI/UX's design); they are put back when the column goes home (the hidden holder in the board view). */
function nameComposerForPage(on) {
    const box = document.getElementById('mb-post-input'), send = document.querySelector('#mb-board .mb-post-send-btn');
    const board = document.getElementById('mb-board'), had = document.getElementById('mb-skip-composer');
    if (on && board && box && !had) { // the first stop after the tabs: 50 Tabs of messages stood between a keyboard and the box (walk 17 M10). It shows only when it has the focus.
        const skip = document.createElement('button'); skip.type = 'button'; skip.id = 'mb-skip-composer'; skip.className = 'skip-link'; skip.textContent = 'Skip to Message the team'; skip.style.minHeight = '44px'; skip.style.fontSize = 'var(--fs-base)'; // a 44 px target that grows with the text (#15522); lazy, so no start CSS
        skip.addEventListener('click', () => box.focus()); board.prepend(skip);
    } else if (!on && had) had.remove();
    for (const [e, name] of [[box, 'Message the team'], [send, 'Send']]) {
        if (!e) continue;
        if (on) { if (e.dataset.boardLabel === undefined) e.dataset.boardLabel = e.getAttribute('aria-label') || ''; e.setAttribute('aria-label', name); }
        else if (e.dataset.boardLabel !== undefined) { e.setAttribute('aria-label', e.dataset.boardLabel); delete e.dataset.boardLabel; }
    }
}

export function leaveBoardPage() {
    const board = document.getElementById('mb-board');
    if (!board || !_boardHome) return;
    nameComposerForPage(false);
    applyView(document.getElementById('mb-messages'), 'chat'); // the board's own page is the chat
    document.querySelector('#mb-tools > .mb-table-tools')?.remove();
    stopBoardPoll();
    bs.currentProject = null;
    board.style.display = 'none'; // display-ok: as above
    if (_boardHome.parent && _boardHome.parent.isConnected) _boardHome.parent.insertBefore(board, _boardHome.next && _boardHome.next.parentElement === _boardHome.parent ? _boardHome.next : null);
    _boardHome = null;
}

export function showMessageBoardProjects() {
    document.getElementById('messageboard-title').textContent = 'Message Board';
    resetBoardSearch();
    bs.currentProject = null;
    state.boardPageProject = null;
    clearNewPill();
    stopBoardPoll();
    // Exit select mode if active
    resetSelection();

    showView("messageboard-view");

    document.getElementById('mb-project-list').style.display = '';
    document.getElementById('mb-board').style.display = 'none';
    document.getElementById('mb-pause-btn').style.display = 'none';
    const sleepBtn2 = document.getElementById('mb-sleep-btn');
    if (sleepBtn2) sleepBtn2.style.display = 'none';
    document.getElementById('mb-delete-btn').style.display = 'none';
    document.getElementById('mb-select-btn').style.display = 'none';

    loadBoardProjectList();
    loadBoardProjects();
}

// ── Project list view ────────────────────────────────────────────────────

async function loadBoardProjectList() {
    const ul = document.getElementById('mb-projects-ul');
    const empty = document.getElementById('mb-projects-empty');
    // Show loading indicator while fetching
    empty.style.display = 'none';
    ul.innerHTML = '<li class="loading-indicator">Loading teams</li>';
    try {
        const projects = await fetchProjects();
        if (!projects.length) {
            ul.innerHTML = '';
            empty.style.display = projects.updates?.length ? 'none' : '';
            if (projects.updates?.length) ul.innerHTML = `<li class="empty-state" role="status">${escapeHtml(projects.updates.join('. '))}</li>`;
            return;
        }
        empty.style.display = 'none';
        ul.innerHTML = projects.map(p => `
            <li class="session-list-item" data-on-click="mb-project" data-project="${escapeAttr(p.project)}"
                style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px"><button type="button" class="row-btn">
                <div>
                    <strong>${escapeHtml(keyLabel(p.project))}</strong>
                    <div class="mb-project-meta">${p.server ? escapeHtml((state.servers || []).find(s => s.id === p.server)?.label || p.server) + ' · ' : ''}${p.subscriber_count} subscriber${p.subscriber_count !== 1 ? 's' : ''}</div>
                </div>
                <span class="mb-project-meta">${p.message_count} messages</span>
            </button></li>
        `).join('');
        if (projects.updates?.length) ul.insertAdjacentHTML('beforeend', `<li class="empty-state" role="status">${escapeHtml(projects.updates.join('. '))}</li>`);
    } catch (e) {
        console.error('Failed to load board project list:', e);
    }
}

// ── Messages ─────────────────────────────────────────────────────────────

/** Tests: how many messages are loaded, how many the board has, and how many are not loaded yet. */
(window.__coral ||= {}).boardCounts = () => ({ shown: bs._allMessages.length, total: bs._totalMessages, notLoaded: bs._loadedOffset });
(window.__coral ||= {}).loadEarlierMessages = loadEarlierMessages;

const SEARCH_HOOKS = { me: OPERATOR_ID, redraw: () => highlightBoard(document.getElementById('mb-messages')), jumpTo: id => focusMessageById(id), first: () => jumpToFirst(), latest: () => jumpToLatest(), expandAll: () => setAllRows(document.getElementById('mb-messages'), true), collapseAll: () => setAllRows(document.getElementById('mb-messages'), false) };

// ── The board as a table (#7921) ─────────────────────────────────────────
let _pill = 'all'; // All, Questions or Mentions me: which rows the table shows
let _tableTeam = null;

function showAllRows() {
    if (_pill !== 'all') document.querySelector('#mb-tools .mb-pill[data-pill="all"]')?.click();
}

/** The table's controls and view on the board's box: the pills and the Table | Chat switch under the search, the open rows dropped when the team changes. */
function applyBoardTable(project) {
    const box = document.getElementById('mb-messages'), host = document.getElementById('mb-tools');
    if (!box || !host) return;
    if (_tableTeam !== project) {
        _tableTeam = project; _pill = 'all'; bs._replyTo = null; importOnce('./board_reply_strip.js').then(r => r.setReplyStrip(document.getElementById('mb-post-input'), null)).catch(() => {});
        forgetOpenRows();
        host.querySelector(':scope > .mb-table-tools')?.remove();
    }
    box.setAttribute('data-pill', _pill);
    watchFold(box);
    applyView(box, boardView());
    mountTableTools(host, {
        view: boardView(), pill: _pill,
        onView: v => { const latest = atLatest(box); const was = [...box.querySelectorAll('.mb-message')].find(r => r.getBoundingClientRect().bottom > box.getBoundingClientRect().top + 1)?.dataset.messageId; saveBoardView(v); applyView(box, v); renderMessages(bs._allMessages); if (latest) goLatest(box); else { const r = box.querySelector(`.mb-message[data-message-id="${CSS.escape(String(was || ''))}"]`); if (r) r.scrollIntoView({ block: 'start' }); } }, // Table and Chat draw the posts in opposite orders: drawn again, at the latest post if you were there, or at the post you were reading
        onPill: p => { _pill = p; box.setAttribute('data-pill', p); }, exportBtn: true,
    });
    countPills(box);
}

onRowActions('.mb-messages-scroll', { reply: replyToMessage, link: copyMessageLink, task: (id, el) => openTask(bs.currentProject, id, el) });

// ── Delete project ───────────────────────────────────────────────────────

// Through the Coral Hub, deleting a board needs Launch on its machine (#3433): below that the
// button is shown disabled with the reason (#3443), and redrawn once the access list is in.
function syncBoardDeleteButton(project) {
    const btn = document.getElementById('mb-delete-btn');
    if (!btn || !project) return;
    const blocked = launchBlockedReason(splitKey(project).server);
    btn.disabled = !!blocked;
    btn.setAttribute('aria-disabled', blocked ? 'true' : 'false');
    btn.title = blocked || '';
    btn.textContent = blocked ? 'Remove team (needs Launch)' : 'Remove team';
}
document.addEventListener('coral:server-access-loaded', () => syncBoardDeleteButton(bs.currentProject));

/** The agents running on this board now, by name (the live list: not asleep, not archived). */
function runningAgentsOn(project) {
    return (state.liveSessions || []).filter(a => inTeam(a, project) && !a.sleeping && !a.archived).map(a => agentWords(a, a.display_name || a.name).role);
}

export function deleteMessageBoardProject() { deleteTeam(state.selectedTeam || bs.currentProject); } // the team on the page, not the last board the Messages tab loaded (#15277: on any other tab that was none, or another team)

/** Remove team: the in-page dialog (what goes, what stays, which agents run), then the DELETE; with agents running its button is "Stop agents and remove", which stops them and then removes the team. A toast says it is done. From the team page's More menu and from the sidebar's team menu (#10318, #15277). */
export async function deleteTeam(project) {
    document.dispatchEvent(new CustomEvent('coral:team-action', { detail: { team: project } }));
    const blocked = project ? launchBlockedReason(splitKey(project).server) : '';
    if (blocked) { showToast(blocked, true); return; }
    if (!project) return;
    const running = runningAgentsOn(project);
    const label = keyLabel(project);
    const { deleteTeamWords } = await importOnce('./delete_team_words.js'); // the words are read when the dialog is asked for, not at start (#16895)
    const words = deleteTeamWords(label, running, project); // and puts "Archive team instead" beside Remove team once the question is up (#21850)
    window.showConfirmModal('Remove team', words, async () => {
        try {
            if (running.length) { // a board with agents running is not deleted (#5043): they are stopped first, here, so the team is not left half there
                const { ok, answer } = await killLiveTeam(project);
                if (!ok) { showToast((answer && answer.error) || 'Could not stop the agents, so the team was not removed.', true); return; }
                dropKilledRows((state.liveSessions || []).filter(a => inTeam(a, project)));
            }
            const resp = await boardFetch(project, ``, { method: 'DELETE' });
            if (!resp.ok) {
                const out = await resp.json().catch(() => ({}));
                showToast(await reasonOf(out, 'The team was not removed.'), true);
                return;
            }
            document.dispatchEvent(new CustomEvent('coral:team-removed', { detail: { team: project } })); // the Inbox drops the team's "Goal closed" rows now, not at its next read (#16895)
            showToast(`Removed team "${label}". Its agents' chats stay in History and its folder is untouched.`);
            if (document.getElementById('team-page-view')?.getClientRects().length) { await window.exitTeamPage?.({ force: true }); (await importOnce('./app_navigation.js')).showHome(); note({ view: 'agents' }, { replace: true }); } // removed from its team page: Home, without opening another agent's chat (#17307)
            else if (document.getElementById('messageboard-view')?.getClientRects().length) showMessageBoardProjects();
            // removed from the sidebar's team menu: the page stays where it is; the live feed takes the group away
        } catch (e) {
            console.error('Failed to remove team:', e);
            showToast('Could not reach Coral to remove the team.', true);
        }
    }, undefined, { label: running.length ? 'Stop agents and remove' : 'Remove team', danger: true });
    { const m = document.getElementById('confirm-modal-message'); if (m) m.replaceChildren(...words.split('\n').flatMap((l, i) => (i ? [document.createElement('br'), l] : [l]))); } // the words are short lines, one under another, not one paragraph (#16895)
}

// ── Polling ──────────────────────────────────────────────────────────────

(window.__coral ||= {}).pollBoardNow = _pollNewMessages; // tests: a poll without waiting 10 s

// ── Init ─────────────────────────────────────────────────────────────────

// What the export and select code needs of the open board (board_export.js).
connectBoard({ project: () => bs.currentProject, messages: () => bs._allMessages, render: () => renderMessages(bs._allMessages), formatTime });


// The board's generated markup (#3645): data-on-* names, never code. Ids and names are checked
// before use; a bad one does nothing. Deleting a message never asked first, and still doesn't.
registerActions({
    'mb-project': el => { const p = textOf(el.dataset.project); if (p) selectBoardProject(p); },
    'mb-msg-select': el => withId(el.dataset.msgId, id => toggleMessageSelect(id, el.checked)),
    'mb-msg-delete': el => withId(el.dataset.msgId, confirmDeleteBoardMessage),
    'mb-msg-more': el => openMessageActions(el),
    'mb-export-agents': el => document.querySelectorAll('.export-agent-cb').forEach(c => { c.checked = el.dataset.checked === '1'; }),
    'mb-export-do': () => doExportBoard(),
    'mb-export-close': () => hideExportBoardModal(),
    'mb-select-all': () => selectAllMessages(),
    'mb-select-none': () => selectNoneMessages(),
    'mb-export-selected': () => exportSelectedAsMarkdown(),
    'mb-share-dropbox': () => BX.shareSelectedViaDropbox(), // #14944
    'mb-select-cancel': () => cancelSelectMode(),
});
