import { serverUrl, personalInboxAllowed, isCloud, splitKey } from './server_base.js';
import { onAccountForgotten } from './local_store.js';
const cache = new Map(); let generation = 0;
onAccountForgotten(() => { generation++; cache.clear(); });
export const glossaryContext = key => splitKey(key || '');
export const glossaryWritable = server => !isCloud() && (!server || server === 'local');
export const glossaryAllowed = server => personalInboxAllowed(server || 'local');
const keyOf = (server, board) => JSON.stringify([server || 'local', board]);
export function glossaryPath(server, board, tail = '') { return serverUrl(`/api/board/${encodeURIComponent(board)}/glossary${tail}`, server); }
// How long a board's words are used without asking again (task #25540: was 5 s, and an idle agent page asked every few seconds). A change made on this page
// clears it at once (writeGlossary); one made elsewhere shows within this, and the read after it is a conditional one (ETag).
const GLOSSARY_FRESH_MS = 30000;
export async function readGlossary(server, board, fresh = false) {
    if (!board || !glossaryAllowed(server)) return [];
    const current = generation, key = keyOf(server, board), old = cache.get(key);
    if (old?.pending) return old.pending;
    if (!fresh && old && Date.now() - old.at < GLOSSARY_FRESH_MS) return old.words;
    const entry = old || { words: [], at: 0, etag: '' }; cache.set(key, entry);
    entry.pending = (async () => {
        const r = await fetch(glossaryPath(server, board), { headers: entry.etag ? { 'If-None-Match': entry.etag } : {} });
        if (current !== generation) return [];
        if (r.status === 304) { entry.at = Date.now(); return entry.words; }
        if (!r.ok) { entry.words = []; entry.etag = ''; throw new Error('The glossary could not be read.'); }
        const data = await r.json(); if (current !== generation) return []; entry.words = Array.isArray(data.words) ? data.words : []; entry.etag = r.headers.get('ETag') || ''; entry.at = Date.now(); return entry.words;
    })().finally(() => { entry.pending = null; });
    return entry.pending;
}
export async function writeGlossary(server, board, method, tail, body) {
    if (!glossaryWritable(server)) throw new Error('Change the glossary on its computer.');
    const current = generation;
    const r = await fetch(glossaryPath(server, board, tail), { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (current !== generation) throw new Error('The account changed. Open the glossary again.');
    if (!r.ok) { const data = await r.json().catch(() => ({})); throw new Error(data.error || 'The glossary change could not be saved.'); }
    cache.delete(keyOf(server, board)); document.dispatchEvent(new CustomEvent('coral-glossary-changed', { detail: { server, board } }));
    return r.status === 204 ? null : r.json().catch(() => null);
}
