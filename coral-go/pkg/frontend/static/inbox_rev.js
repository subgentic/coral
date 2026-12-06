/* The Inbox's change signatures (task #24634, goal #376): the live feed carries one short string per Needs you list (inbox_rev: asks, waiting, proposals,
 * grants, skills, runs, devices, links, comments, goals, artifacts), and a list is read again only when its string moved. Before, every live update read each
 * list again once its own 15 to 30 s had passed, whatever happened: about 30 requests a minute on an idle, busy Coral.
 *
 * Frames that move signatures are taken together: the first move waits DEBOUNCE_MS for the rest, then the Inbox looks once (coral:inbox-rev), and each
 * list whose string moved is read, one read per list. A question asked of the Operator is on the feed at once (the server kicks it), so it shows within
 * about 2 s on every page. Nothing seen moves some changes (a question answered by a plain post, a grant expiring): every list is read again at least every
 * SAFETY_MS. Without signatures (an older Coral, the Hub, a page that reads other computers too) each list keeps its own timer, as before. */
import { isCloud } from './server_base.js';
import { state } from './state.js';

const DEBOUNCE_MS = 1000, SAFETY_MS = 300000;
let applied = null, pending = null, timer = null;
const readAt = {}; // kind -> the signature the list's last read started at

/** The feed's signatures (websocket.js, each frame that carries them). */
export function publishInboxRev(map) {
    if (!map || typeof map !== 'object') return;
    pending = { ...(pending || applied || {}), ...map };
    if (timer) return; // the first move's wait takes the frames after it too: a steady stream of moves still looks once a second, never later
    timer = setTimeout(() => {
        timer = null;
        const was = applied; applied = pending; pending = null;
        const moved = Object.keys(applied).filter(k => !was || was[k] !== applied[k]);
        if (was && moved.length) document.dispatchEvent(new CustomEvent('coral:inbox-rev', { detail: { moved } }));
    }, applied ? DEBOUNCE_MS : 0); // the first signatures are taken at once: they only say where the lists stand
}

// Signatures speak for this computer only: a page that reads other computers' lists as well (registered computers, the Hub) keeps the timers.
const driven = kinds => !!applied && !isCloud() && !(state.servers && state.servers.length) && kinds.every(k => k in applied);

/** Whether a list read at `at` (ms) is still current: by its kinds' signatures when the feed has them, else by its own `freshMs`. */
export function inboxFresh(kinds, at, freshMs) {
    kinds = [].concat(kinds);
    if (!driven(kinds)) return Date.now() - at < freshMs;
    if (!at || Date.now() - at >= SAFETY_MS) return false;
    let same = true;
    for (const k of kinds) {
        if (!(k in readAt)) readAt[k] = applied[k]; // read before the first signatures arrived: that read counts as of them
        else if (readAt[k] !== applied[k]) same = false;
    }
    return same;
}

/** Call as a list's read starts: what it reads is current as of the signatures now. */
export function noteInboxRead(kinds) {
    if (!applied) return;
    for (const k of [].concat(kinds)) if (k in applied) readAt[k] = applied[k];
}
