/* The board's pause, sleep, per-message delete and copy-link controls (moved out of message_board.js, #8399; no behaviour change). */
import { importOnce, loadedModule } from './import_once.js';
import { build, keyRoute } from './routes.js';
import { copyText, showToast } from './utils.js';
import { boardFetch, pathId, teamFetch } from './server_base.js';
import { bs } from './board_state.js';
import { state } from './state.js';
const { renderMessages } = await importOnce('./board_window.js'); // a part of the board page's group: loaded with it

let isSleeping = false;
let stopping = ''; // the team being put to sleep, until the answer is in (task #27079)

/** Copy link: the message's own address (the team page's Board tab with the message's number). */
export async function copyMessageLink(id) {
    if (!bs.currentProject) return;
    const url = `${location.origin}${build(keyRoute('team', bs.currentProject, 'messages', Number(id)))}`;
    try { if (!(await copyText(url))) throw new Error('Copy failed'); showToast('Link copied'); } catch { showToast('Could not copy the link', true); }
}

export async function loadPausedState(project, say = true) {
    try {
        const resp = await boardFetch(project, `/paused`);
        const data = await resp.json();
        bs.isPaused = !!data.paused;
        updatePauseButton(say);
    } catch (e) {
        bs.isPaused = false;
        updatePauseButton(say);
    }
}

function updatePauseButton(say = true) {
    // the page's own item is text; the team panel's button is an icon that one function paints (#5491)
    window.__coral?._setBoardChatPaused?.(bs.isPaused, say); // the team panel's Board tab says it in its ... menu and its banner (#13585)
    const btn = document.getElementById('mb-pause-btn');
    if (!btn) return;
    // A sleeping team's board is paused by the sleep: one name for the way out, Wake team, here and in the Sleep item (#12335).
    const put = (n, t) => { if (n.textContent !== t) n.textContent = t; }; // the same words are not written again: the team's state is read many times a second (task #26982)
    put(btn, isSleeping ? 'Wake team' : bs.isPaused ? 'Resume team' : 'Pause team');
    const note = document.getElementById('mb-pause-note'); if (note) put(note, isSleeping ? 'Starts every agent again; the board takes messages again.' : bs.isPaused ? 'Agents get messages again when you resume.' : 'Agents stop receiving new messages until you resume.'); // what it does (#10008)
    btn.classList.toggle('mb-action-danger', bs.isPaused);
    // On the team page the Sleep item of the same menu is already the way out (Wake team, with its own line): the Pause item says it a second time while the team sleeps (#16394), so it waits.
    const inTeamMenu = !!btn.closest('#team-page-more-menu');
    btn.hidden = isSleeping && inTeamMenu; if (note) note.hidden = btn.hidden;
}

// One pause for the page and the Board column (#15331): team_pause.js reads the team's state first, wakes a team the sleep paused, and says what it did.
export async function toggleBoardPause() {
    if (isSleeping) { const t = bs.currentProject || state.boardPageProject; if (t) (await importOnce('./team_actions.js')).toggleTeamSleep(t, 'wake'); return; }
    await (await importOnce('./team_pause.js')).toggleTeamPause(); // awaited: a caller that waits sees it said
}

// The × on a message asks first: a deleted message is gone for every reader. The wording names the
// sender and the start of the text, so a mis-click on the wrong row is easy to spot (#3696).
 export function confirmDeleteBoardMessage(messageId) {
    const m = bs._allMessages.find(x => x.id === messageId);
    const text = m ? String(m.content || '').replace(/\s+/g, ' ').trim() : '';
    const what = m ? `the message from ${m.job_title || 'Unknown'}${text ? ` ("${text.length > 60 ? text.slice(0, 60) + '\u2026' : text}")` : ''}` : `message #${messageId}`;
    window.showConfirmModal('Delete message', `Delete ${what}? This cannot be undone.`, () => deleteBoardMessage(messageId), undefined, { label: 'Delete message', danger: true });
}

async function deleteBoardMessage(messageId) {
    if (!bs.currentProject) return;
    try {
        const resp = await boardFetch(bs.currentProject, `/messages/${pathId(messageId)}`, {
            method: 'DELETE',
        });
        if (!resp.ok) {
            console.error('Delete message failed:', resp.status);
            return;
        }
        // Remove locally and re-render
        bs._allMessages = bs._allMessages.filter(m => m.id !== messageId);
        bs._totalMessages = Math.max(0, bs._totalMessages - 1);
        bs._countedTotal = Math.max(0, bs._countedTotal - 1);
        renderMessages(bs._allMessages);
    } catch (e) {
        console.error('Failed to delete message:', e);
    }
}

export async function loadSleepState(project) {
    try {
        const resp = await teamFetch(project, n => `/api/sessions/live/team/${encodeURIComponent(n)}/sleep-status`);
        const data = await resp.json();
        isSleeping = !!data.sleeping;
        updateSleepUI();
    } catch (e) {
        isSleeping = false;
        updateSleepUI();
    }
}

document.addEventListener('coral:team-archived-changed', () => updateSleepUI()); // Archive or Restore: the Board's notice and box say the way back at once (task #23298)

function updateSleepUI() {
    const archived = !!loadedModule('./archived_teams.js')?.isArchived?.(state.boardPageProject || bs.currentProject); // an archived team sleeps too, and its way back is Restore team (task #23298)
    const btn = document.getElementById('mb-sleep-btn');
    if (btn) {
        btn.textContent = isSleeping ? 'Wake team' : 'Sleep team';
        btn.classList.toggle('btn-warning', isSleeping);
    }
    const banner = document.getElementById('mb-sleep-banner');
    if (banner) {
        banner.style.display = isSleeping ? '' : 'none';
        const text = banner.querySelector('.mb-sleep-text');
        if (text) text.textContent = archived ? 'This team is archived. Restore team (in More) brings it back; its agents come back asleep.' : 'This team is sleeping. Messages are paused until you use Wake team (in More).'; // the words of the item More has (task #23298)
    }
    updatePauseButton(false); // Repainting sleep controls is not a pause change.
    const input = document.getElementById('mb-post-input');
    const sendBtn = document.querySelector('#mb-board .btn-primary');
    const going = !!stopping && stopping === (state.boardPageProject || bs.currentProject);
    if (input) {
        input.disabled = isSleeping || going;
        input.placeholder = going ? 'Putting the team to sleep…' : isSleeping ? (archived ? 'Team is archived. Restore team to send messages' : 'Team is sleeping. Wake team to send messages') : innerWidth < 640 && input.closest('#team-panel-messages') ? 'Message team…' : 'Message the team (the Orchestrator reads every post)';
    }
    if (sendBtn) {
        sendBtn.disabled = isSleeping || going;
        sendBtn.style.opacity = isSleeping || going ? '0.4' : '';
    }
}

document.addEventListener('coral:team-going-to-sleep', e => {
    stopping = e.detail.pending ? e.detail.team : '';
    if ((state.boardPageProject || bs.currentProject) === e.detail.team) updateSleepUI();
});

// Sleep team or Wake team from anywhere (the Agents tab, the card, the page): the board follows (#12335).
document.addEventListener('coral:team-sleep-changed', e => {
    if (!bs.currentProject || !e.detail || e.detail.team !== bs.currentProject) return;
    loadSleepState(bs.currentProject);
    loadPausedState(bs.currentProject);
});
