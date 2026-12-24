/* The pure parts of the Queues tab's Task pools (task #29055): a pool's address, the sidebar's rows, the counts. No DOM, so a node test can run them (queue_task_pools.js draws; queue_tab.js lists). */
import { markHidden } from './visible_marks.js';

const words = v => markHidden(String(v ?? ''), { strict: true });
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A pool's key in the sidebar: the team (escaped), then the pool's id (0: the team's built-in pool, which has no row yet). */
export const poolKey = p => `${encodeURIComponent(p.board)}@${p.id}`;
/** The page's address for a key: ?task_pool=TEAM/ID. */
export function queryOfKey(key) {
    const s = String(key || ''), i = s.lastIndexOf('@');
    if (i < 1) return '';
    try { return `?task_pool=${encodeURIComponent(decodeURIComponent(s.slice(0, i)))}/${s.slice(i + 1)}`; } catch { return ''; }
}
/** ?task_pool=TEAM/ID back to a key; '' when it is not one. */
export function keyOfQuery(value) {
    const s = String(value || ''), i = s.lastIndexOf('/');
    return i > 0 && /^\d+$/.test(s.slice(i + 1)) ? `${encodeURIComponent(s.slice(0, i))}@${s.slice(i + 1)}` : '';
}
export const idleCount = p => (p.members || []).filter(m => m.state === 'idle').length;

/** The sidebar's rows for the Task pools section: the pool, its team and how many agents, and how many ready tasks wait in it. */
export function poolNavItems(list) {
    return (list || []).map(p => {
        const n = (p.members || []).length, waiting = p.queued_count || 0, sub = `${words(p.board)} · ${plural(n, 'agent')}`;
        return { key: `pool:${poolKey(p)}`, label: words(p.name), sub, icon: 'groups', ...(waiting ? { count: `${waiting} waiting`, words: `${words(p.name)}, ${sub}, ${waiting} waiting` } : { words: `${words(p.name)}, ${sub}` }) };
    });
}
