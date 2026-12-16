/* A team that was just woken (#10052): until its agents report in, the team page's status says how many have, not only "waiting for first signal". The page asks wakingSince(team); it is 0 when the team was not woken
 * here, or when two minutes have passed (an agent that never reports is the "needs attention" story, not a progress line for ever). */
import { state } from './state.js';
import { inTeam } from './server_base.js';
import { redrawLiveList } from './list_hooks.js';
import { importOnce } from './import_once.js';

const WAKING_MAX_MS = 120000;
const since = new Map();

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
