/* A team that was just woken (#10052): until its agents report in, the team page's status says how many have, not only "waiting for first signal". The page asks wakingSince(team); it is 0 when the team was not woken
 * here, or when two minutes have passed (an agent that never reports is the "needs attention" story, not a progress line for ever). */
import { state } from './state.js';
import { inTeam } from './server_base.js';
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
    const done = () => {
        if (!up) return;
        up = false;
        toast?.remove();
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(x => x !== sheet);
        asking.delete(team);
        say();
    };
    done.words = teamSleepFailureWords; // what to say when a member did not stop
    return done;
}

/** What a Sleep that could not stop every terminal says: who, and the first reason in the server's words. Plain text. */
export function teamSleepFailureWords(team, failed) {
    const name = f => String(f.name || 'an agent');
    const rest = failed.slice(1).map(name);
    return `Team "${team}" is asleep, but Coral could not stop ${name(failed[0])}${failed[0].error ? `: ${String(failed[0].error)}` : ''}${rest.length ? `. Also not stopped: ${rest.join(', ')}` : ''}.`;
}
