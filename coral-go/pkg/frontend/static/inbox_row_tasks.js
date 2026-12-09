/* Show tasks (goal #347, spec v5 section 11): a task's status and assignee, read after the list draws. One GET /api/board/tasks a computer with the ids shown (100 a request), 500 ms after
 * the last draw, 2 s at most after the first, one in flight a computer; kept 60 s, so a poll with nothing new sends nothing. */
import { serverFetch } from './server_base.js';

const FIELDS = 'id,title,status,assigned_to,goal_id,board_id,updated_at,created_person,last_person,last_verb', TTL = 60e3;
const cache = new Map(), wants = new Map(), busy = new Set(), asked = new Set(), calls = new Map(); // `server|id` -> { t, at } (t null: missing); server -> ids wanted; in flight; server -> onChange list
let timer = 0, first = 0;

/** The known facts of these tasks (Map id -> task); the rest are asked for once the list settles, and onChange runs when an answer changes one. */
export function taskFacts(server, ids, onChange) {
    const out = new Map(), now = Date.now();
    for (const id of ids) {
        const e = cache.get(`${server}|${id}`);
        if (e?.t) out.set(id, e.t);
        if ((!e || now - e.at > TTL) && !asked.has(`${server}|${id}`)) { if (!wants.has(server)) wants.set(server, new Set()); wants.get(server).add(id); }
    }
    if (wants.has(server)) { const l = calls.get(server) || []; if (!l.includes(onChange)) l.push(onChange); calls.set(server, l); schedule(now); }
    return out;
}
/** The goal/task page just read these same task records: share its authoritative status. */
export function rememberTaskFacts(server, rows) {
    for (const t of rows) {
        const key = `${server}|${t.id}`, old = cache.get(key);
        if (!old?.t || !old.t.updated_at || !t.updated_at || Date.parse(t.updated_at) >= Date.parse(old.t.updated_at)) cache.set(key, { t, at: Date.now() });
    }
}
/** Forget tasks that changed: asked for again next time. No arguments: all. */
export function forgetTasks(server, ids) {
    for (const k of [...cache.keys()]) { const [s, id] = k.split('|'); if ((!server || s === server) && (!ids || ids.includes(Number(id)))) cache.delete(k); }
}
function schedule(now) {
    if (!timer) first = now; clearTimeout(timer);
    timer = setTimeout(send, Math.max(0, Math.min(500, first + 2000 - now)));
}
function send() {
    timer = 0;
    for (const [server, set] of [...wants]) if (!busy.has(server)) { wants.delete(server); ask(server, [...set]); } // a computer in flight: its ids go after the answer
}
async function ask(server, ids) {
    const done = calls.get(server) || [], key = id => `${server}|${id}`; calls.delete(server); busy.add(server); ids.forEach(id => asked.add(key(id))); let changed = false;
    try {
        for (let i = 0; i < ids.length; i += 100) {
            const started = Date.now(), part = ids.slice(i, i + 100), r = await serverFetch(server, `/api/board/tasks?${part.map(id => `id=${id}`).join('&')}&fields=${FIELDS}`, { signal: AbortSignal.timeout(8000) });
            if (!r.ok) break;
            const got = new Map(((await r.json())?.tasks || []).map(t => [Number(t.id), t])), at = Date.now();
            for (const id of part) { if (cache.get(key(id))?.at >= started) continue; const t = got.get(Number(id)) || null; if (JSON.stringify(cache.get(key(id))?.t ?? null) !== JSON.stringify(t)) changed = true; cache.set(key(id), { t, at }); }
        }
    } catch { /* the rows stay as drawn; the next poll asks again */ }
    busy.delete(server); ids.forEach(id => asked.delete(key(id)));
    if (changed) done.forEach(f => f());
    if (wants.has(server)) schedule(Date.now());
}
