// Dashboard-only writer threshold for one exact agent session. Never infer it
// from the currently loaded transcript page or the computer's whole roster.
import { serverFetch, normServer } from './server_base.js';
const sessions = new Map();
const keyOf = (session, server) => JSON.stringify([normServer(server), session]);
// The sessions where someone other than this computer's own person ('local') has written (task #25446): until then one writer at most has
// typed, no byline can show, and nothing is read (selecting an agent fetched GET /api/people and GET /api/record-actors every time).
const others = new Set();
export function noteWriter(session, server, person) {
    if (!session || !person || person === 'local') return false;
    const key = keyOf(session, server);
    if (others.has(key)) return false;
    if (others.size >= 256) others.delete(others.values().next().value);
    others.add(key);
    return true;
}
export const writersNeeded = (session, server) => others.has(keyOf(session, server));
export function hasMultipleWriters(session, server) {
    return (sessions.get(keyOf(session, server))?.people.size || 0) > 1;
}
/** The person keys that typed in this agent (as last read). */
export const writerKeys = (session, server) => [...(sessions.get(keyOf(session, server))?.people || [])];
export function loadWriters(session, server, force = false) {
    if (!session) return Promise.resolve();
    const key = keyOf(session, server);
    let entry = sessions.get(key);
    if (!entry) {
        if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
        entry = { people: new Set(), at: 0, loading: null };
        sessions.set(key, entry);
    }
    if (entry.loading) {
        if (force) entry.reload = true;
        return entry.loading;
    }
    if (!force && Date.now() - entry.at < 30000) return Promise.resolve();
    entry.loading = (async () => {
        try {
            const query = new URLSearchParams({ kind: 'terminal_input', ref: session });
            const response = await serverFetch(server, `/api/record-actors?${query}`, { headers: { Accept: 'application/json' } });
            if (!response.ok) return;
            const data = await response.json();
            entry.people = new Set(Array.isArray(data.people) ? data.people.filter(p => typeof p === 'string' && p) : []);
            entry.at = Date.now();
            document.dispatchEvent(new CustomEvent('coral:agent-writers', { detail: { session, server } }));
        } catch { /* A failed read never invents a writer. */ }
        finally {
            entry.loading = null;
            if (entry.reload) { entry.reload = false; loadWriters(session, server, true); }
        }
    })();
    return entry.loading;
}
