// The team page's tab counts, read by the same rules as the lists they stand for (task #27884, the Operator on 2.1.53-rc1: 'This number is bouncing around'). Loaded when a team page reads its counts, off the start path.
import { boardFetch } from './server_base.js';

/** Archived: archived, or offline with its session ended. The Agents list and the tab both use it. */
export const isArchivedAgent = (a) => a.availability === 'archived' || (a.availability === 'offline' && !!a.ended_session);
/** The Agents tab's number: every agent that is not archived, or every agent of an archived team. null: unknown. */
export const shownAgentCount = (data, teamArchived) => Array.isArray(data?.agents) ? data.agents.filter(a => teamArchived || !isArchivedAgent(a)).length : null;

/** The open goals, every page: the route answers oldest first, 200 a page, so one page of every state counted only the open goals among the oldest 200 while the Goals list read them all. null: unknown, the tab keeps its number. */
export async function openGoalCount(team) {
    let n = 0, cursor = '';
    for (let page = 0; page < 20; page++) {
        const r = await boardFetch(team, `/goals?state=proposed,active,blocked&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), data = await r.json();
        if (!r.ok) return null;
        n += (Array.isArray(data) ? data : data.goals || []).filter(x => ['proposed', 'active', 'blocked'].includes(String(x.state).toLowerCase())).length;
        cursor = Array.isArray(data) ? '' : String(data.next_cursor || '');
        if (!cursor) return n;
    }
    return null;
}
