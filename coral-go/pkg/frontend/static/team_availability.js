import { reasonOf } from './request_json.js';
import { publishArtifactsRev } from './artifacts_feed.js';
import { importOnce } from './import_once.js';
import { boardFetch, dropBody, fetchValidated, sessionTeamKey } from './server_base.js';
import { platform } from './platform/detect.js';

const availabilityCache = new Map();
// Polling state per team: when the next background refresh is allowed and the
// request in flight, if any. Every window polls on each sidebar render, so one
// slow /status must not stack identical requests behind it.
const availabilityNextAt = new Map();
const availabilityInFlight = new Map();
// Request order per team: a response only replaces the cache when it was
// started after the one that last wrote it, so a slow background poll cannot
// overwrite a newer forced refresh (e.g. right after removing a reminder).
let availabilitySeq = 0;
const availabilityWrittenSeq = new Map();
const AVAILABILITY_MIN_INTERVAL_MS = 5000;

export function getCachedAgentAvailability(session) {
    if (!session) return null;
    // The session id first, on any board: an agent's name repeats across boards (Lead Developer on
    // several teams), so a name match could show another team's state (#3473). Live-session refreshes
    // can briefly omit board_project, which the global id match covers.
    const byId = agents => session.session_id ? agents?.find(a => a.session_id === session.session_id) : undefined;
    const byName = agents => agents?.find(a => a.name === session.name || a.subscriber_id === session.name);
    const snapshot = availabilityCache.get(sessionTeamKey(session));
    const direct = byId(snapshot?.agents);
    if (direct) return direct;
    for (const cached of availabilityCache.values()) {
        const found = byId(cached.agents);
        if (found) return found;
    }
    // No row has this session id: its own team's row by name, else (no team known for it) any board's.
    if (snapshot) return byName(snapshot.agents) || null;
    if (session.board_project) return null; // its team is known and not cached: another team's Lead is not its state (#13695, F9)
    for (const cached of availabilityCache.values()) {
        const found = byName(cached.agents);
        if (found) return found;
    }
    return null;
}

function fetchTeamAvailability(team, validated = false) {
    const started = Date.now();
    const seq = ++availabilitySeq;
    const request = (async () => {
        try {
            let data;
            if (validated) {
                // A background poll finds the status unchanged most of the time: it sends the last one's validator and, on a 304, keeps the data it has (#9337).
                const r = await fetchValidated('board-status ' + team, headers => boardFetch(team, `/status`, { cache: 'no-store', headers }));
                if (!r.ok) { dropBody(r.resp); throw new Error(`Availability could not be loaded (${r.resp.status}).`); }
                data = r.notModified && availabilityCache.has(team) ? availabilityCache.get(team) : JSON.parse(r.text);
            } else {
                const response = await boardFetch(team, `/status`, { cache: 'no-store' });
                if (!response.ok) throw new Error(`Availability could not be loaded (${response.status}).`);
                data = await response.json();
            }
            if (seq > (availabilityWrittenSeq.get(team) || 0)) {
                availabilityWrittenSeq.set(team, seq);
                availabilityCache.set(team, data);
                publishArtifactsRev({ [team]: data.artifacts_rev });
            }
            return data;
        } finally {
            // Measured from completion and backed off when the server is slow,
            // so a /status slower than the interval cannot overlap itself.
            const latency = Date.now() - started;
            availabilityNextAt.set(team, Date.now() + Math.max(AVAILABILITY_MIN_INTERVAL_MS, 2 * latency));
            if (availabilityInFlight.get(team) === request) availabilityInFlight.delete(team);
        }
    })();
    availabilityInFlight.set(team, request);
    return request;
}

/** Background polls skip hidden tabs, a team with a request in flight (its
 *  starter re-renders on the result), and the backoff window; they serve the
 *  cache on error. Native webviews can report hidden permanently, so they
 *  always poll. force (the team view: open, Refresh, after a reminder change)
 *  always sends its own request, since one already in flight may predate the
 *  change the user just made, and throws on error. */
export async function refreshTeamAvailability(team, force = false) {
    if (!team) return null;
    if (!force) {
        if (!platform.isNative && document.hidden) return null;
        if (availabilityInFlight.has(team) || Date.now() < (availabilityNextAt.get(team) || 0)) return null;
    }
    try {
        return await fetchTeamAvailability(team, !force);
    } catch (err) {
        if (force) throw err;
        return availabilityCache.get(team) || null;
    }
}

/** The team page's own timers (the Agents tab's 15 s poll, the header's 3 s / 30 s read, task #28948): not a user action, so no request of their own. They
 *  join the one in flight (the sidebar's, or each other's) and otherwise send the last answer's validator, so a status that did not change is a 304. Throws
 *  on error like force, since the page shows its own failed state. */
export function pollTeamAvailability(team) {
    return availabilityInFlight.get(team) || fetchTeamAvailability(team, true);
}

function availabilitySignature(data) {
    return JSON.stringify((data?.agents || []).map(a => [a.session_id, a.subscriber_id, a.name, a.availability, !!a.reminder, a.reminder_interval_seconds || 0]));
}

/** Background refresh for the sidebar: resolves true only when the fields the
 *  sidebar renders (availability badge, reminder) changed, so a poll with no
 *  change does not trigger another full re-render. */
export async function refreshTeamAvailabilityIfChanged(team) {
    if (/^\/inbox(?:\/|$)/.test(location.pathname) || document.body.dataset.navTab === 'hub-inbox') return false; // Inbox reads its attention sources; hidden Agents badges refresh when that view opens.
    const before = availabilitySignature(availabilityCache.get(team));
    const snapshot = await refreshTeamAvailability(team);
    return !!snapshot && availabilitySignature(snapshot) !== before;
}

/** Open the team page on its Agents tab (the Team view, #7453). */
export function showTeamAvailabilityWorkspace(team, options = {}) {
    return importOnce('./team_page.js').then(m => m.openTeamPage(team, { tab: 'agents', replace: !!options.restore }));
}

export const remindAgent = async (team, subscriber, existing = null, onChanged = null) => {
    // Its own dialog (#6329): window.prompt is not available in the native app
    const { openReminderDialog } = await importOnce('./reminder_dialog.js');
    const name = existing?.name || subscriber;
    // Edit reminder opens with the instruction and the exact interval in force: a route of its own for the person (the availability read is shared and cached, so it never carries the text). Anything but a 200 saying active is "no text to show": the box opens empty with the interval the Team view has.
    let inForce = null;
    if (existing?.reminder) {
        try {
            const resp = await boardFetch(team, `/reminder?subscriber_id=${encodeURIComponent(subscriber)}`);
            const body = resp.status === 200 ? await resp.json() : null;
            if (body && body.active === true && typeof body.message === 'string') inForce = body;
        } catch { /* no text to show */ }
    }
    openReminderDialog({
        title: existing?.reminder ? `Edit the reminder for ${name}` : `Remind ${name}`,
        intro: (every) => `Sends this instruction to ${name} ${every} until you stop it.`,
        askMessage: true,
        minutes: Number(inForce?.interval_seconds) > 0 ? inForce.interval_seconds / 60 : existing?.reminder_interval_seconds ? existing.reminder_interval_seconds / 60 : 5, // exact: 30 seconds opens as 0.5, 150 as 2.5
        message: inForce ? inForce.message : '', // the instruction in force, as the server stores it (the dialog shows it as one line)
        submitLabel: existing?.reminder ? 'Save reminder' : 'Start reminder',
        onSubmit: async ({ message, seconds }) => {
            const response = await boardFetch(team, `/reminder`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({subscriber_id:subscriber,message,interval_seconds:seconds}) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) return { ok: false, error: await reasonOf(data, 'Could not start the reminder') };
            window.showToast?.('Agent reminder started');
            if (typeof onChanged === 'function') await onChanged();
            return { ok: true };
        },
    });
};

export const stopAgentReminder = async (team, subscriber, onChanged = null) => {
    try {
        const response = await boardFetch(team, `/reminder`, { method:'DELETE', headers:{'Content-Type':'application/json'}, body:JSON.stringify({subscriber_id:subscriber}) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            window.showToast?.(await reasonOf(data, 'Could not remove reminder'), true);
            return false;
        }
        window.showToast?.('Agent reminder removed');
        // The status endpoint is the source of truth for the icon and action
        // buttons. Refresh the open view immediately so removal is visible
        // without requiring the operator to close and reopen Team view.
        if (typeof onChanged === 'function') await onChanged();
        return true;
    } catch (error) {
        window.showToast?.(error?.message || 'Could not remove reminder', true);
        return false;
    }
};
