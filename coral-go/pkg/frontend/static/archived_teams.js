/* Which teams are archived (#21850), by team key. The projects list says it (archived, archived_at on each team: fetchProjects notes it here); Archive team and Restore team set it at once. Lazy: loaded by the
   Teams page, the team page and the archive module, not at start. The sidebar does not use it: the live list's rows carry team_archived. */
import { splitKey, identityKey, boardFetch, inTeam, teamFetch } from './server_base.js';
import { state } from './state.js';

const at = new Map(); // team key -> when it was archived ('' when unknown)
const kept = new Map(); // team key -> how many goals the archived team keeps (the projects list says it, #21924)

const open = new Map(); // team key -> its open goals (the projects list's goals_brief.open), for its Teams row ("4 active goals", task #22530)

export const goalsKept = key => kept.get(String(key ?? '')) || 0;
/** A team's open goals as the projects list last said, or null when it has not said. */
export const openGoals = key => (open.has(String(key ?? '')) ? open.get(String(key ?? '')) : null);

export const isArchived = key => at.has(String(key ?? ''));
/** When a team was archived ('' when not known or not archived). */
export const archivedAt = key => at.get(String(key ?? '')) || '';

export function setArchived(key, on, when = '') {
    const k = String(key ?? '');
    if (!k || on === at.has(k)) return;
    if (on) at.set(k, when); else at.delete(k);
    document.dispatchEvent(new CustomEvent('coral:team-archived-changed', { detail: { team: k, archived: on } }));
}

/** What a projects list says: each team's archived flag, from the rows of `server` (rows of this computer carry bare names). */
export function noteArchivedRows(rows, server = null) {
    for (const p of Array.isArray(rows) ? rows : []) {
        if (!p || !p.project) continue;
        const key = server && server !== 'local' ? identityKey(server, splitKey(p.project).name) : String(p.project);
        if (p.archived && p.goals_kept) kept.set(key, p.goals_kept); else kept.delete(key);
        if (p.goals_brief && Number.isFinite(Number(p.goals_brief.open))) open.set(key, Number(p.goals_brief.open)); else open.delete(key);
        setArchived(key, !!p.archived, p.archived_at || '');
    }
}

// The team page's tab counts, by the same rules as the lists they stand for (tasks #27884 and #27929, the Operator on 2.1.53-rc1: 'This number is bouncing around').

const OPEN = ['proposed', 'active', 'blocked'];
/** Archived: archived, or offline with its session ended. The Agents list and the tab both use it. */
export const isArchivedAgent = (a) => a.availability === 'archived' || (a.availability === 'offline' && !!a.ended_session);
/** An archived team shows its archived agents too: the board's flag (the projects list, Archive team) or its live rows' (#21850). One function for the poll and the list (task #27929). */
export const teamIsArchived = (team) => isArchived(team) || (state.liveSessions || []).some(s => inTeam(s, team) && s.team_archived);
/** The Agents tab's number: every agent that is not archived, or every agent of an archived team. null: unknown. The Archived chip changes the rows shown, not this number. */
export const shownAgentCount = (data, team) => Array.isArray(data?.agents) ? data.agents.filter(a => teamIsArchived(team) || !isArchivedAgent(a)).length : null;

/** The open goals. One read: the goals read across boards, narrowed to this board, answers each state's total on its first page (state_counts, task #27929).
 * A Coral without it: every page of the board's open goals (the route answers oldest first, 200 a page, task #27884). null: unknown, the tab keeps its number. */
export async function openGoalCount(team) {
    const r = await teamFetch(team, n => `/api/goals?board=${encodeURIComponent(n)}&state=${OPEN.join(',')}&limit=1`), data = await r.json().catch(() => null);
    if (r.ok && data?.state_counts && typeof data.state_counts === 'object') return OPEN.reduce((n, s) => n + (Number(data.state_counts[s]) || 0), 0);
    let n = 0, cursor = '';
    for (let page = 0; page < 20; page++) {
        const r = await boardFetch(team, `/goals?state=${OPEN.join(',')}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), data = await r.json();
        if (!r.ok) return null;
        n += (Array.isArray(data) ? data : data.goals || []).filter(x => OPEN.includes(String(x.state).toLowerCase())).length;
        cursor = Array.isArray(data) ? '' : String(data.next_cursor || '');
        if (!cursor) return n;
    }
    return null;
}
