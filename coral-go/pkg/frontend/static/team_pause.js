/* The team's pause, as the person sees it (#15331, walk 22): one line under the header says Paused since when and what happens (agents get new messages when you resume) with a Resume button,
 * and the Actions menu item is Pause team / Resume team and says what it did in a toast. It stands on its own: it does not wait for the Board tab to have been opened (its code loads with the Board tab, so a first click
 * from any other tab found nothing to run and did nothing). The truth is the server's: GET /paused answers { paused, since, by_sleep }; POST /pause and /resume change it. A pause that sleep put there is
 * Asleep, not Paused: nothing here draws for it. Loaded on demand (importOnce); zero start bytes. */
import { reasonOf } from './request_json.js';
import { state } from './state.js';
import { boardFetch } from './server_base.js';
import { showToast } from './utils.js';
import { bs } from './board_state.js';
import { importOnce, loadedModule } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
const { isQueued } = await importOnce('./queued_mark.js'); // a pure helper in its own file so a node test can reach it
await loadStyles('team_pause.css');

const pausedSince = new Map(); // team -> when its pause began, while it is paused
/** The mark on a message posted since the pause began (the Board's rows and the dock's chat ask for it through loadedModule). */
export const queuedBadge = (m, team = state.boardPageProject) => (!m.is_system && isQueued(m.created_at, pausedSince.get(team)) ? '<span class="mb-queued">Queued: delivered on resume</span>' : '');
/** The dock's chat read /paused for its team: it keeps the pause time so its rows say Queued too (a team asleep is not a pause). */
export function noteDockPause(team, data) {
    if (data && data.paused && !data.by_sleep && typeof data.since === 'string') pausedSince.set(team, data.since); else pausedSince.delete(team);
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const clock = iso => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };

/** What the page knows of the team's pause: { team, paused, since, bySleep } (the team page reads state.teamPause for its header). */
function remember(team, data, say = false) {
    const wasSince = pausedSince.has(team) ? pausedSince.get(team) : null; // what the Board's rows were last drawn with
    const archived = team === state.boardPageProject && !!document.querySelector('#team-page-view.team-archived'); // an archived team's pause is the archive's own (the server pauses on Archive, clears on Restore): the Archived notice and Restore team say it, not a second Paused line with a Resume that leaves it archived (task #23298)
    state.teamPause = { team, paused: !!data.paused && !data.by_sleep && !archived, since: typeof data.since === 'string' ? data.since : '', bySleep: !!data.by_sleep };
    bs.isPaused = !!data.paused;
    if (state.teamPause.paused) pausedSince.set(team, state.teamPause.since); else pausedSince.delete(team); // messages since the pause are marked Queued
    window.__coral?._setBoardChatPaused?.(!!data.paused, say); // the Board dock's menu and banner
    syncButton();
    drawBar();
    // the Board's rows again, with or without the mark, only when the mark's answer changed: this runs on every poll, and drawing the rows again replaces them, so a message a link has just jumped to loses its mark (#15566: Open board from the Inbox)
    if ((pausedSince.has(team) ? pausedSince.get(team) : null) !== wasSince) { try { loadedModule('./board_window.js')?.renderMessages?.(bs._allMessages); } catch { /* the Board is not on screen */ } }
    document.dispatchEvent(new CustomEvent('coral:team-pause-changed', { detail: { team, paused: state.teamPause.paused } }));
}

/** The Actions menu item's words (the same button the Board column owns, adopted into the team page's menu). A team asleep keeps its own word, Wake Team. */
function syncButton() {
    const b = document.getElementById('mb-pause-btn'), p = state.teamPause; if (!b || !p) return;
    const say = (n, t) => { if (n.textContent !== t) n.textContent = t; }; // the same words are not written again: the status is read many times a second (task #26982)
    if (!p.bySleep) say(b, p.paused ? 'Resume team' : 'Pause team');
    const note = document.getElementById('mb-pause-note');
    if (note && !p.bySleep) say(note, p.paused ? 'Agents get messages again when you resume.' : 'Agents stop receiving new messages until you resume.');
    b.classList.toggle('mb-action-danger', !!p.paused && !p.bySleep);
}

/** The line under the header while the team is paused, with the way out. */
function drawBar() {
    const p = state.teamPause, head = document.getElementById('team-page-head'); if (!head) return;
    let bar = document.getElementById('team-pause-bar');
    if (!p || !p.paused || p.team !== state.boardPageProject) { if (bar) bar.hidden = true; return; }
    if (!bar) {
        bar = el('div', 'team-pause-bar'); bar.id = 'team-pause-bar'; bar.setAttribute('role', 'status');
        const text = el('span', 'team-pause-text'); const btn = el('button', 'btn btn-small team-pause-resume', 'Resume team'); btn.type = 'button';
        btn.addEventListener('click', () => toggleTeamPause());
        bar.append(text, btn); head.after(bar);
    }
    const at = p.since ? clock(p.since) : '';
    bar.firstChild.textContent = `${at ? `Paused since ${at}` : 'Paused'}: agents get new messages when you resume, and so does an answer you send.`; // an answer to a question that arrives while paused waits too (walk 80 #19)
    bar.hidden = false;
}

/** Reads the pause from the server and draws it. The team page calls it when it opens and on its counts' poll. */
export async function readTeamPause(team = state.boardPageProject, say = false) {
    if (!team) return null;
    try {
        const r = await boardFetch(team, '/paused');
        if (!r.ok) return null;
        const data = await r.json();
        if (team !== state.boardPageProject) return null; // another team came up while it was read
        remember(team, data, say);
        return state.teamPause;
    } catch { return null; }
}

/** Pause or resume the team on screen, and say it. A team asleep is woken instead (its pause is sleep's own). */
export async function toggleTeamPause(team = state.boardPageProject) {
    if (!team) return;
    document.dispatchEvent(new CustomEvent('coral:team-action', { detail: { team } }));
    await readTeamPause(team); // read first, every time: a click acts on the server's pause, not on a copy gone stale (and a first click is never lost for want of one)
    const p = state.teamPause;
    if (p && p.bySleep) { (await importOnce('./team_actions.js')).toggleTeamSleep(team, 'wake'); return; }
    const resume = !!(p && p.paused);
    try {
        const r = await boardFetch(team, resume ? '/resume' : '/pause', { method: 'POST' });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) { showToast(`Could not ${resume ? 'resume' : 'pause'} the team${data && data.error ? `: ${await reasonOf(data, 'it was refused')}` : ''}.`, true); return; }
        await readTeamPause(team, true); // the pause time comes from the server; the live region says what changed
        if (resume) showToast('Team resumed: agents get messages again.', false, 4000); // a pause is said once, by the line under the header (#16361); the line is gone on resume, so the toast says that
    } catch { showToast(`Could not ${resume ? 'resume' : 'pause'} the team (the connection failed).`, true); }
}
