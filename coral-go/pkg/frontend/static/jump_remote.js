/* The other computers in the search box (task #26636). The box asks each connected computer for its own hits with the same GET /api/jump-search it asks this one, through the dashboard's existing per-computer path
 * (serverFetch), and shows what comes back under that computer's name, never mixed into this computer's groups. A far Coral is not trusted to be small or well-formed: each answer has 2.5 s and 256 KB, is parsed
 * and then cut down to the few fields and rows the box shows (ids are numbers or 64 hex digits, a board key is plain text of a short, known shape, every text is clipped), and nothing from it is ever used as markup,
 * a selector or an address. Through the Coral Hub no computer is asked (the route is Operator-only on its own computer): the box says to search that computer from its own page. One request per computer per try, a Retry is one more, never a loop. */
import { state } from './state.js';
import { serverFetch, isCloud } from './server_base.js';
import { remoteServers, statusMeta } from './server_status.js';

export const TIME_MS = 2500, MAX_BYTES = 256 * 1024;
const KINDS = ['goals', 'tasks', 'artifacts', 'messages'];
const SAFE_BOARD = /^\w[\w.:-]{0,119}$/; // a team's own key on that computer: no "@" (a key that names another computer is never taken from an answer) and no slash

/** The computers the box can name: [{ id, name, ask }], ask false (with `why`) for one that is not online. Empty through the Hub. */
export function computers() {
    if (isCloud()) return [];
    return remoteServers().map(s => {
        const online = s.status === 'online';
        return { id: String(s.id), name: String(s.label || s.name || s.id).slice(0, 60), ask: online, why: online ? '' : `${String(s.label || s.name || s.id).slice(0, 60)} is ${statusMeta(s.status).label.toLowerCase()}` };
    });
}
/** Something to tell the person: through the Hub there is no call, only where to search. Nothing when there are no other computers. */
export const hubNote = () => (isCloud() && Array.isArray(state.servers) && state.servers.some(s => s && s.id) ? 'Search this computer from its own page.' : '');
export const anyComputers = () => computers().length > 0 || !!hubNote();

const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
function readCapped(resp) {
    const len = Number(resp.headers.get('content-length'));
    if (len > MAX_BYTES) return Promise.reject(new Error('too big'));
    if (!resp.body || !resp.body.getReader) return resp.text().then(t => { if (t.length > MAX_BYTES) throw new Error('too big'); return t; });
    const reader = resp.body.getReader(), dec = new TextDecoder(); let got = 0, text = '';
    const pump = () => reader.read().then(({ done, value }) => {
        if (done) return text + dec.decode();
        got += value.byteLength;
        if (got > MAX_BYTES) { reader.cancel().catch(() => {}); throw new Error('too big'); }
        text += dec.decode(value, { stream: true });
        return pump();
    });
    return pump();
}
/** A far answer cut down to rows the box can show: { kind, id, board, team, title, state, at }, at most `cap` per kind. */
export function cleanGroups(body, cap) {
    const out = [], groups = (body && typeof body === 'object' && body.groups && typeof body.groups === 'object') ? body.groups : {};
    for (const kind of KINDS) {
        const rows = Array.isArray(groups[kind]) ? groups[kind].slice(0, cap) : [];
        for (const h of rows) {
            if (!h || typeof h !== 'object' || typeof h.board !== 'string' || !SAFE_BOARD.test(h.board)) continue;
            const raw = String(h.id == null ? '' : h.id), numbered = kind === 'goals' || kind === 'tasks';
            if (numbered ? !/^[1-9]\d{0,11}$/.test(raw) : !/^[\w.:-]{0,80}$/.test(raw)) continue; // a number for a goal or task; for a file or message only a short plain id (it is never used to open anything)
            const id = numbered ? Number(raw) : raw;
            out.push({ kind, id, board: h.board, team: clip(h.team, 80), title: clip(h.title, 120) || 'Untitled', state: clip(h.state, 24), at: typeof h.at === 'string' || Number.isFinite(h.at) ? h.at : '' });
        }
    }
    return out;
}
/** Ask one computer: { rows } or { error: 'timeout' | 'failed' | 'refused' }. */
export async function askComputer(c, text, kind) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), TIME_MS);
    try {
        const resp = await serverFetch(c.id, `/api/jump-search?${new URLSearchParams(kind && KINDS.includes(kind) ? { q: text, kind } : { q: text })}`, { signal: ctl.signal });
        if (resp.status === 401 || resp.status === 403) return { error: 'refused' };
        if (!resp.ok) return { error: 'failed' };
        return { rows: cleanGroups(JSON.parse(await readCapped(resp)), kind ? 30 : 6) };
    } catch (e) {
        return { error: ctl.signal.aborted ? 'timeout' : 'failed' };
    } finally { clearTimeout(timer); }
}
