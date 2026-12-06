/* Per-computer attention totals, independent of which review pages are loaded.
 * Unknown and partial sources never become an authoritative zero. */
import { state } from './state.js';
import { inboxFresh, noteInboxRead } from './inbox_rev.js'; // read when the list's signature moved (task #24634)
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
    if (!force && key === lastSources && at && inboxFresh('artifacts', at, EVERY_MS)) return Promise.resolve(false);
    lastSources = key; at = Date.now(); noteInboxRead('artifacts');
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
    if (!force && key === skillsSources && skillsAt && inboxFresh('skills', skillsAt, EVERY_MS)) return Promise.resolve(false);
    skillsAt = Date.now(); skillsSources = key; noteInboxRead('skills');
    skillsPending = (async () => {
        const before = JSON.stringify([skillCount(), skillRows()]);
        await loadPendingSkills({ hub: nativeInbox(), sources: list, urlOf: serverUrl });
        return before !== JSON.stringify([skillCount(), skillRows()]);
    })().catch(() => false).finally(() => { skillsPending = null; });
    return skillsPending;
}

export const refreshAttention = (notify, force) => Promise.all([refreshCounts(force), refreshSkills(force)]).then(results => { if (results.some(Boolean)) notify(); }).catch(() => {});
