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

/** Agents that are there: a member whose session is archived or ended ("offline") is a seat, not an agent at work (task #29339). */
export const liveCount = p => (p.members || []).filter(m => m.state !== 'offline').length;
/** What a row is called: the built-in pool is every agent of its team, so it is named for the team, not "Team" (task #29339); a pool the team made keeps its own name. */
export const poolTitle = p => (p.builtin ? p.board : p.name);
/** "5 agents", and how many seats are offline when some are. */
export function agentsWords(p) { const off = (p.members || []).length - liveCount(p); return `${plural(liveCount(p), 'agent')}${off ? ` · ${off} offline` : ''}`; }
/** A pool nobody is at work in: no agent that is there, nothing waiting, parked or in progress. The sidebar folds these away (task #29339). */
export const isQuiet = p => !liveCount(p) && !(p.queued_count || 0) && !(p.parked_count || 0) && !(p.in_progress_count || 0);

/** The sidebar's rows for the Task pools section: the pool (the team's name for its built-in pool), the team and how many agents, and how many ready tasks wait in it. Pools in use come first, the quiet ones after (quiet: true). */
export function poolNavItems(list) {
    const rows = (list || []).map(p => {
        const sub = `${p.builtin ? 'Everyone on the team' : words(p.board)} · ${agentsWords(p)}`, waiting = p.queued_count || 0, label = words(poolTitle(p)), spoken = `${label}, ${sub}`;
        return { key: `pool:${poolKey(p)}`, label, sub, icon: 'groups', quiet: isQuiet(p), ...(waiting ? { count: `${waiting} waiting`, words: `${spoken}, ${waiting} waiting` } : { words: spoken }) };
    });
    return [...rows.filter(r => !r.quiet), ...rows.filter(r => r.quiet)];
}

// in_progress_count includes unrelated work by pool members. Only these totals describe pickups.
export function pickupSummary(p) {
    if (!(p.picked_up_count > 0)) return '';
    return `${p.picked_up_count} picked up · ${p.completed_count || 0} done` + (p.failed_count > 0 ? ` · ${p.failed_count} failed` : '');
}

export function pickupStatus(item) {
    if (item.outcome === 'failed') return 'Failed';
    switch (item.status) {
        case 'completed': return 'Done';
        case 'review_pending': return 'In review';
        case 'in_progress': return 'In progress';
        case 'cancelled': return 'Cancelled';
        default: return 'Pending';
    }
}

export function pickupDuration(item) {
    const seconds = Math.floor((Date.parse(item.completed_at) - Date.parse(item.picked_up_at)) / 1000);
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    return `${Math.floor(minutes / 60)}h` + (minutes % 60 ? ` ${minutes % 60}m` : '');
}
