/* When this browser first saw an agent's own open request that came with no start time (task #26175). Coral Hub relays a session's waiting_kind and words but not its waiting_since, so such a
 * row sank under days-old files in Needs you with no time. Needs you dates it from here instead: newest first, its time where every row's is. Kept per request, the newest 200. */
import { browserLocal } from './safe_storage.js';

const KEY = 'coral-wait-first-seen', OWN_KINDS = new Set(['permission', 'question', 'plan', 'elicitation']);
let seen = null;

/** The time the request was first seen here (ISO), set now when it is new. */
export function waitFirstSeen(s) {
    if (!seen) { try { const v = JSON.parse(browserLocal.get(KEY) || '[]'); seen = new Map(Array.isArray(v) ? v : []); } catch { seen = new Map(); } }
    const key = JSON.stringify([s.server || 'local', s.session_id || s.name || '', s.waiting_kind || '', s.waiting_summary || '']);
    let at = seen.get(key);
    if (!at) { at = new Date().toISOString(); seen.set(key, at); while (seen.size > 200) seen.delete(seen.keys().next().value); try { browserLocal.set(KEY, JSON.stringify([...seen])); } catch { /* kept for this page */ } }
    return at;
}

/** A waiting agent's row with no start time of its own: when it was first seen here; '' for every other row. */
export const seenAt = r => r && r.waiting_for_input && !r.waiting_since && OWN_KINDS.has(r.waiting_kind) ? waitFirstSeen(r) : '';
