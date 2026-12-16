/* Per-computer attention totals, independent of which review pages are loaded.
 * Unknown and partial sources never become an authoritative zero. */
import { state } from './state.js';
import { isCloud, nativeInbox, serverUrl } from './server_base.js';
import { importOnce } from './import_once.js';
import { loadPendingSkills, skillRows, skillCount } from './needs_skills.js';
import { knownOlder, markOlder, refusedByConnector, LIST_KIND } from './query_skew.js';

export const COUNT_PATH = '/api/team-artifacts?tag=for%20review&waiting=1&muted=0&versions=newest&limit=1';
const EVERY_MS = 30000;
let unread = null, summary = null, at = 0, pending = null, lastSources = '', refreshAgain = false;
const sources = () => [...new Set([...(isCloud() ? [] : ['local']), ...(state.hub ? (state.servers || []).filter(s => s.id && s.id !== 'local' && s.status === 'online').map(s => s.id) : [])])];
export const countedUnread = () => unread;
export const countSummary = () => summary;
export function refreshCounts(force = false) {
    const list = sources(), key = JSON.stringify(list);
    if (pending) { if (force) refreshAgain = true; return pending; }
    if (!force && key === lastSources && at && state.inboxFresh('artifacts', at, EVERY_MS)) return Promise.resolve(false);
    lastSources = key; at = Date.now();
    pending = (async () => {
        const replies = await Promise.all(list.map(async server => {
            try {
                // A computer on an older release refuses waiting and muted (#14317). Without them the total would count muted and not-waiting files too, so there is no plain fallback: that computer's count is unknown (no number from it), never a wrong one,
                // and it is not asked again while it is known to refuse.
                if (knownOlder(server, LIST_KIND)) return { server, total: null };
                const { readArtifacts } = await importOnce('./artifact_reads.js');
                const response = await readArtifacts(server, COUNT_PATH);
                if (await refusedByConnector(response)) { markOlder(server, LIST_KIND); return { server, total: null }; }
                const data = await response.json();
                if (response.status === 403 && (data.code === 'owner_only' || data.error === 'owner_only')) return { server, total: 0, ownerOnly: true };
                if (!response.ok || data.partial || data.truncated || data.failed_boards?.length || !Number.isSafeInteger(data.total) || data.total < 0) throw new Error('count unavailable');
                return { server, total: data.total };
            } catch { return { server, total: null }; }
        }));
        // A response for a removed computer cannot certify the new source set.
        if (JSON.stringify(sources()) !== key) { at = 0; unread = null; summary = null; return true; }
        const next = { sources: replies, complete: list.length > 0 && replies.every(r => r.total !== null),
            knownTotal: replies.reduce((n, r) => n + (r.total || 0), 0) };
        const changed = JSON.stringify(next) !== JSON.stringify(summary);
        summary = next; unread = next.complete ? next.knownTotal : null;
        if (!next.complete) state.inboxFailed?.('artifacts');
        return changed;
    })().then(async changed => {
        pending = null;
        if (refreshAgain) { refreshAgain = false; return (await refreshCounts(true)) || changed; }
        return changed;
    });
    return pending;
}

// Skills are attention on every screen, not only after Inbox has loaded its rows.
let skillsAt = 0, skillsSources = '', skillsPending = null;
export function refreshSkills(force = false) {
    if (isCloud() && !nativeInbox()) return Promise.resolve(false);
    const list = sources(), key = JSON.stringify(list);
    if (skillsPending) return skillsPending;
    if (!force && key === skillsSources && skillsAt && state.inboxFresh('skills', skillsAt, EVERY_MS)) return Promise.resolve(false);
    skillsAt = Date.now(); skillsSources = key;
    skillsPending = (async () => {
        const before = JSON.stringify([skillCount(), skillRows()]);
        await loadPendingSkills({ hub: nativeInbox(), sources: list, urlOf: serverUrl });
        return before !== JSON.stringify([skillCount(), skillRows()]);
    })().catch(() => { state.inboxFailed?.('skills'); return false; }).finally(() => { skillsPending = null; });
    return skillsPending;
}

/* The Inbox's change signatures (task #24634, goal #376). The live feed carries one short string per Needs you list (inbox_rev: asks, waiting, proposals, grants,
 * skills, runs, device_keys, links, comments, goals, artifacts), and a list is read again only when its string moved. Before, every live update read each list again
 * once its own 15 to 30 s had passed, whatever happened: about 30 requests a minute on an idle, busy Coral. Here, not in the start path: this module is loaded on
 * every page shortly after start (inbox_tab.js), and until then each list keeps its own time.
 * Frames that move signatures are taken together: the first move waits DEBOUNCE_MS for the rest, then the Inbox looks once and each list whose string moved is read,
 * one read per list. A question asked of the Operator is on the feed at once (the server kicks it), so it shows within about 2 s on every page. Nothing seen moves
 * some changes (a question answered by a plain post, a grant expiring): every list is read again at least every SAFETY_MS. Signatures speak for this computer
 * only: a page that reads other computers' lists too (registered computers, the Hub) keeps the timers. */
const DEBOUNCE_MS = 1000, SAFETY_MS = 300000;
let applied = null, timer = null, update = null;
const readAs = {}; // kind -> the signature the list's last read was current as of
function takeInboxRev() {
    if (timer || !state.inboxRev) return; // the first move's wait takes the frames after it too: a steady stream of moves still looks once a second
    timer = setTimeout(() => {
        timer = null;
        const was = applied;
        applied = { ...state.inboxRev };
        if (was && Object.keys(applied).some(k => was[k] !== applied[k])) update?.();
    }, applied ? DEBOUNCE_MS : 0); // the first signatures are taken at once: they only say where the lists stand
}
// Every board post moves waiting (a reply may end a wait), and the feed carries only a signature for asks, not the rows.
// Keep the first change prompt. During a burst, leave readAs untouched until the trailing check so the latest list wins
// even if the feed goes quiet. Comments and explicit user actions can still refresh immediately (#27050).
const nextRead = { asks: 0, waiting: 0 }, trailing = {};
function deferBurst(kind) {
    const delay = nextRead[kind] - Date.now();
    if (delay > 0) {
        trailing[kind] ??= setTimeout(() => { delete trailing[kind]; update?.(); }, delay);
        return true;
    }
    nextRead[kind] = Date.now() + 4000;
    return false;
}
const FAILED = {}; // a list whose last read failed: back on its own time (and back-off) until a read succeeds
/** Whether a list read at `at` is current: by its own `ms` without signatures; with them, until one of its kinds moved or SAFETY_MS passed. A list whose read failed
 * waits its own `ms` again (its back-off), not for the next move. Callers ask last, so a "not current" is a read, which is current as of the signatures now. */
state.inboxFresh = (kinds, at, ms) => {
    kinds = [].concat(kinds);
    // Signatures speak only while the feed is open: one that dropped (a network blip, a restart, a page that detached it) moves nothing, so each list keeps its own time until it is back (task #24695).
    if (!applied || state.coralWs?.readyState !== 1 || isCloud() || state.servers?.length || !kinds.every(k => k in applied)) return Date.now() - at < ms;
    let moved = null, failed = false;
    for (const k of kinds) {
        if (readAs[k] === FAILED) failed = true;
        else if (!(k in readAs)) readAs[k] = applied[k]; // read before the first signatures: that read counts as of them
        else if (readAs[k] !== applied[k]) moved = moved ? 'multiple' : k;
    }
    if (at && !failed && (moved === 'asks' || moved === 'waiting') && deferBurst(moved)) return true;
    const fresh = !!at && Date.now() - at < (failed ? ms : moved ? 0 : SAFETY_MS);
    if (!fresh) for (const k of kinds) readAs[k] = applied[k];
    return fresh;
};
/** A list's read failed (each reader says so where it keeps what was drawn). */
state.inboxFailed = kinds => { for (const k of [].concat(kinds)) readAs[k] = FAILED; };
state.onInboxRev = takeInboxRev;
takeInboxRev();

// The skills are read after the counts, not beside them: a first paint of Needs you asks a computer for at most six things (hub_inbox_first_paint_requests), and the skills' read is one more than that.
export const refreshAttention = (notify, force) => { update = notify; return refreshCounts(force).catch(() => false).then(counted => refreshSkills(force).then(skills => { if (counted || skills) notify(); })).catch(() => {}); };
