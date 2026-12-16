import { serverUrl, personalInboxAllowed, isCloud, splitKey } from './server_base.js';
import { onAccountForgotten } from './local_store.js';
const cache = new Map(), pageCache = new Map(); let generation = 0;
onAccountForgotten(() => { generation++; cache.clear(); pageCache.clear(); });
export const glossaryContext = key => splitKey(key || '');
export const glossaryWritable = server => !isCloud() && (!server || server === 'local');
export const glossaryAllowed = server => personalInboxAllowed(server || 'local');
const keyOf = (server, board) => JSON.stringify([server || 'local', board]);
export function glossaryPath(server, board, tail = '') { return serverUrl(`/api/board/${encodeURIComponent(board)}/glossary${tail}`, server); }
// Local changes invalidate just that team before decoration redraws. Edits by agents and other pages
// send no event here, so the next read after five minutes checks the ETag (#27050).
const GLOSSARY_FRESH_MS = 5 * 60000;
// Keep the ETag for a conditional read. An old request still in flight cannot fill the replacement entry.
document.addEventListener('coral-glossary-changed', ({ detail }) => {
    if (!detail?.board) return;
    const key = keyOf(detail.server, detail.board), old = cache.get(key);
    if (old) cache.set(key, { words: old.words, etag: old.etag, until: 0, error: null });
});
const GLOSSARY_RETRY_MS = 30000;
// A failed read is remembered too (task #26638: it was not, and a busy chat redrew every 40 ms, so a board whose glossary answered 404 through Coral Hub was asked
// about 95 times a minute). A 404 (no glossary there: an older Coral, or a Hub route that is closed) is not asked again for 10 minutes; any other failure, a 500 or no
// answer, waits 30 s. Within that time every caller gets the same error, a fresh read (the Glossary page) included.
const GLOSSARY_GONE_MS = 600000;
export async function readGlossary(server, board, fresh = false) {
    if (!board || !glossaryAllowed(server)) return [];
    const key = keyOf(server, board), old = cache.get(key);
    if (old?.pending) return old.pending;
    if (old && Date.now() < old.until && (!fresh || old.error)) { if (old.error) throw old.error; return old.words; }
    const entry = old || { words: [], until: 0, etag: '', error: null }; cache.set(key, entry);
    const failed = (ms) => { entry.words = []; entry.etag = ''; entry.error = new Error('The glossary could not be read.'); entry.until = Date.now() + ms; throw entry.error; };
    entry.pending = (async () => {
        let r;
        try { r = await fetch(glossaryPath(server, board), { headers: entry.etag ? { 'If-None-Match': entry.etag } : {} }); } catch { if (cache.get(key) !== entry) return []; failed(GLOSSARY_RETRY_MS); }
        if (cache.get(key) !== entry) return [];
        if (r.status === 304) { entry.until = Date.now() + GLOSSARY_FRESH_MS; return entry.words; }
        if (!r.ok) failed(r.status === 404 ? GLOSSARY_GONE_MS : GLOSSARY_RETRY_MS);
        const data = await r.json().catch(() => null); if (cache.get(key) !== entry) return [];
        if (!data) failed(GLOSSARY_RETRY_MS);
        entry.words = Array.isArray(data.words) ? data.words : []; entry.etag = r.headers.get('ETag') || ''; entry.error = null; entry.until = Date.now() + GLOSSARY_FRESH_MS; return entry.words;
    })().finally(() => { entry.pending = null; });
    return entry.pending;
}
// Decoration shares one owner-only read per computer; values remain keyed by team.
export async function readPageGlossary(server, board) {
    if (!board || !glossaryAllowed(server)) return [];
    const key = server || 'local', current = generation;
    let pending = pageCache.get(key);
    if (!pending) {
        pending = (async () => {
            const response = await fetch(serverUrl('/api/glossaries', server));
            if (response.status === 404) return null; // Older linked Corals keep their per-team route/cache.
            if (!response.ok) throw new Error('The glossaries could not be read.');
            const data = await response.json();
            return current === generation ? data.teams || {} : {};
        })();
        pageCache.set(key, pending);
    }
    const teams = await pending;
    if (current !== generation || pageCache.get(key) !== pending || !glossaryAllowed(server)) return [];
    if (teams === null) return readGlossary(server, board);
    return Object.hasOwn(teams, board) && Array.isArray(teams[board]) ? teams[board] : [];
}
document.addEventListener('coral-glossary-changed', () => pageCache.clear());
export async function writeGlossary(server, board, method, tail, body) {
    if (!glossaryWritable(server)) throw new Error('Change the glossary on its computer.');
    const current = generation;
    const r = await fetch(glossaryPath(server, board, tail), { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (current !== generation) throw new Error('The account changed. Open the glossary again.');
    if (!r.ok) { const data = await r.json().catch(() => ({})); throw new Error(data.error || 'The glossary change could not be saved.'); }
    document.dispatchEvent(new CustomEvent('coral-glossary-changed', { detail: { server, board } }));
    return r.status === 204 ? null : r.json().catch(() => null);
}
