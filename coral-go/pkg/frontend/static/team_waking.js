/* A team that was just woken (#10052): until its agents report in, the team page's status says how many have, not only "waiting for first signal". The page asks wakingSince(team); it is 0 when the team was not woken
 * here, or when two minutes have passed (an agent that never reports is the "needs attention" story, not a progress line for ever). */
import { state } from './state.js';
import { inTeam, keyLabel, splitKey, teamFetch } from './server_base.js';
import { showConfirmModal } from './confirm_dialog.js';
import { redrawLiveList } from './list_hooks.js';
import { importOnce } from './import_once.js';
import { showToast } from './utils.js';

const WAKING_MAX_MS = 120000;
const since = new Map();
const asking = new Set(); // teams whose Sleep has no answer yet

/** Whether Sleep team was confirmed for this team and the answer is still out: a board drawn after that reads it here. */
export function isGoingToSleep(team) { return asking.has(team); }

/** Apply a completed Sleep/Wake team response to the local session rows, notify active_teams so a slept team moves into the asleep fold immediately (#26973), update team page availability, and redraw. */
export async function applyTeamSleep(boardName, sleeping, failedIds = new Set()) {
    for (const s of state.liveSessions) {
        // Team wake leaves archived agents asleep (#3030); a plain terminal is never put to sleep (#25710); Sleep team clears stale sleep_reason and unread counts (#26973).
        if (inTeam(s, boardName) && !s.archived && !failedIds.has(s.session_id) && (!sleeping || s.agent_type !== 'terminal')) {
            s.sleeping = sleeping;
            s.sleep_reason = null;
            if (sleeping) s.board_unread = 0;
        }
    }
    try {
        const at = await importOnce('./active_teams.js');
        at.noteTeamSleep?.(boardName, sleeping);
    } catch (_) {}
    noteTeamSleep(boardName, sleeping);
    redrawLiveList();
}

/** The team's Wake just went through (or its Sleep: the progress is over). The team page reads its availability again at once and says so, not at the next poll (#10359). */
export function noteTeamSleep(team, sleeping) {
    if (sleeping) since.delete(team); else since.set(team, Date.now());
    document.dispatchEvent(new CustomEvent('coral:team-sleep-changed', { detail: { team, sleeping } }));
}

/** When the team was woken from here and is still within the progress window, else 0. */
export function wakingSince(team) {
    const t = since.get(team) || 0;
    if (t && Date.now() - t > WAKING_MAX_MS) { since.delete(team); return 0; }
    return t;
}

/** Every agent has reported, or the person left: the progress line is done. */
export function stopWaking(team) { since.delete(team); }

/** Sleep team was confirmed, and ending the terminals takes a few seconds: say so at once and dim the team's row and its members' rows until the answer is in (task #27079). Returns what takes it all down again. */
export function showGoingToSleep(team, label) {
    const toast = showToast(`Putting team "${label}" to sleep…`, false, Infinity);
    if (toast) toast.dataset.at = String(Number.MAX_SAFE_INTEGER); // it is about the request, not the page: a change of page does not take it away (notifications.js)
    const q = v => `"${CSS.escape(String(v))}"`;
    // the sidebar's rows carry the session id; the team page's agent rows carry the board name or the session id
    const rows = state.liveSessions.filter(s => inTeam(s, team) && !s.archived && !s.sleeping && s.agent_type !== 'terminal')
        .flatMap(s => [`[data-session-id=${q(s.session_id)}]`, ...[s.session_id, s.display_name].filter(Boolean).map(k => `.agents-row[data-row-key=${q(k)}]`)]);
    rows.push(`.desktop-team-row:has([data-team=${q(team)}])`, `.phone-team-row[data-team-key=${q(team)}]`); // the Teams lists, where a team on another computer has no member rows
    const sheet = new CSSStyleSheet(); // a rule, not a class on each row: it holds through every redraw of the lists
    sheet.replaceSync(`${rows.join(',')}{opacity:.6;cursor:progress}`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    const say = () => document.dispatchEvent(new CustomEvent('coral:team-going-to-sleep', { detail: { team } }));
    asking.add(team);
    say();
    let up = true;
    return () => {
        if (!up) return;
        up = false;
        toast?.remove();
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(x => x !== sheet);
        asking.delete(team);
        say();
    };
}

/** What a Sleep that could not stop every terminal says: who, and the first reason in the server's words. Plain text. */
export function teamSleepFailureWords(team, failed) {
    const name = f => String(f.name || 'an agent');
    const rest = failed.slice(1).map(name);
    return `Team "${team}" is asleep, but Coral could not stop ${name(failed[0])}${failed[0].error ? `: ${String(failed[0].error)}` : ''}${rest.length ? `. Also not stopped: ${rest.join(', ')}` : ''}.`;
}

/** Wake team found members that were ended (Stop agents, or their own exit) and says so: ask once to resume them all, each in its own folder with its earlier chat, on the team's own computer. */
async function offerResumeEnded(boardName, ended) {
    if (!Array.isArray(ended) || !ended.length) return;
    const { endedSessionOf, resumeEndedAgents, resumeEndedWords, resumeEndedQuestion } = await importOnce('./resume_ended.js');
    const members = ended.map(endedSessionOf).filter(Boolean);
    if (!members.length) return;
    const { server, name: board } = splitKey(boardName);
    showConfirmModal('Resume agents', resumeEndedQuestion(keyLabel(boardName), members.map(m => m.name)), async () => {
        const result = await resumeEndedAgents(server, ended, board);
        showToast(resumeEndedWords(keyLabel(boardName), result), result.failed.length > 0);
    }, undefined, { danger: false, label: 'Resume agents' });
}

/** What a Wake that started some of the team and not all says: who did not start, and the first reason in the server's words (#14172). Plain text. */
function teamWakeFailureWords(team, failed) {
    const name = f => String(f.name || 'An agent');
    const first = failed[0];
    const rest = failed.slice(1).map(name);
    return `Team "${team}" is only partly awake. ${name(first)} did not start${first.error ? `: ${String(first.error)}` : ''}${rest.length ? `. Also not started: ${rest.join(', ')}` : ''}.`;
}

/** Sleep team or Wake team: the request and everything it says (moved out of team_actions.js, which is on the start path). */
export async function runTeamSleep(team, action) {
    let done = () => {}; // takes down "Putting team to sleep…" (task #27079)
    try {
        if (action === 'sleep') done = showGoingToSleep(team, keyLabel(team));
        const resp = await teamFetch(team, n => `/api/sessions/live/team/${encodeURIComponent(n)}/${action}`, { method: 'POST' });
        const data = await resp.json().catch(() => ({}));
        // The route answers 200 with ok: false when it did nothing (no sessions on that board): that is a refusal to say, not a team that is awake (#12417: Sleep team "did nothing" and said nothing).
        if (!resp.ok || data.ok === false) {
            showToast(data.error || data.message || `Could not ${action} the team (HTTP ${resp.status})`, true);
            if (action === 'wake') offerResumeEnded(team, data.ended); // members Stop agents ended: one click brings them back (#14208)
            return;
        }
        const sleeping = !!data.sleeping;
        const failed = Array.isArray(data.failed) ? data.failed.filter(f => f && typeof f.session_id === 'string') : []; // members whose terminal did not start (#14172) stay asleep on the page; one a Sleep could not stop is asleep all the same
        const failedIds = new Set(sleeping ? [] : failed.map(f => f.session_id));
        await applyTeamSleep(team, sleeping, failedIds).catch(() => {}); // updates rows, active_teams fold, team page availability, and redraws (#10052, #10359, #26973)
        done();
        if (failed.length) { showToast((sleeping ? teamSleepFailureWords : teamWakeFailureWords)(keyLabel(team), failed), true); return; }
        showToast(sleeping ? `Team "${keyLabel(team)}" is now sleeping` : `Team "${keyLabel(team)}" is awake`);
    } catch (e) {
        showToast('Failed to toggle team sleep', true);
    } finally {
        done();
    }
}
