/* The read of the skills that wait for the Operator (#12139, goal #191, #13841), loaded with the Inbox's read (needs_skills.js): the rows and the count stay in needs_skills.js, which inbox_tab.js reads at load. */
import { responseUpdateError } from './server_base.js';
import { readOutcome as gap } from './needs_incomplete.js';
import { setPending } from './needs_skills.js';

const byServer = new Map(); // server -> { rows, count }
/** Read the skills that wait. On a computer: GET /api/skills?status=pending. Through a Hub (#13841): each computer's own GET /api/needs-you?kind=skill, read through the Hub's /api/remote/<computer>/ (#14046: a bare path is the Hub's
 *  own origin, which has no such route, so every Inbox load said "skills from hub could not be read"), gives the rows and the count of every skill waiting there, shown with "approve at the computer" and no buttons (the Hub
 *  cannot approve one). `sources` are the computers to read and `urlOf(path, server)` is how a path reaches one (the caller has both). A refused or missing route, or a failed read,
 *  is not "no skills": that computer's rows stay as they were and the Inbox says not everything is shown, naming it (needs_incomplete.js); only a 200 with an empty list is nothing waiting. One computer's failure
 *  marks only its own source. */
async function readPendingSkills({ hub = false, sources = [], urlOf = null } = {}) {
    if (hub) {
        const servers = [...new Set((sources || []).filter(s => typeof s === 'string' && s))];
        for (const gone of [...byServer.keys()]) if (!servers.includes(gone)) { byServer.delete(gone); gap('skills', gone, true); } // a computer no longer read has no note either
        await Promise.all(servers.map(async server => {
            try {
                const r = await fetch(urlOf ? urlOf('/api/needs-you?kind=skill', server) : '/api/needs-you?kind=skill');
                if (!r.ok) { gap('skills', server, false, false, (await responseUpdateError(r, server))?.message || ''); if (r.status === 401 || r.status === 403) byServer.set(server, { rows: [], count: 0 }); return; } // access taken away: none drawn, and the note says so
                const d = await r.json();
                if (!d || !Array.isArray(d.items)) { gap('skills', server, false); return; } // not a list: not "nothing waiting"
                const rows = d.items.filter(i => i && i.kind === 'skill' && typeof i.id === 'string').map(i => ({ id: i.id, hub: true, server, line: String(i.line || ''), publisher_agent: i.from || '', publisher_team: i.team || '', created_at: i.at || '' }));
                const n = Number(d && d.counts && d.counts.skill);
                byServer.set(server, { rows, count: Number.isFinite(n) && n >= rows.length ? n : rows.length });
                gap('skills', server, true);
            } catch { gap('skills', server, false); }
        }));
        return setPending(servers.flatMap(server => (byServer.get(server) || { rows: [] }).rows), servers.reduce((sum, server) => sum + (byServer.get(server) || { count: 0 }).count, 0));
    }
    byServer.clear();
    setPending(null); // a computer's count is its rows
    let rows = null; // a failed read keeps the rows there were
    try { const r = await fetch('/api/skills?status=pending'); if (!r.ok) { gap('skills', 'local', false); if (r.status === 401 || r.status === 403) rows = []; } else { const got = (await r.json()).skills; if (Array.isArray(got)) { rows = got; gap('skills', 'local', true); } else gap('skills', 'local', false); } } catch { gap('skills', 'local', false); }
    return setPending(rows);
}

// The first-paint count and Inbox can arrive together: share the same read.
const reads = new Map();
export function loadPendingSkills(opts = {}) {
    const key = JSON.stringify([!!opts.hub, opts.sources || []]);
    if (reads.has(key)) return reads.get(key);
    const read = readPendingSkills(opts).finally(() => reads.delete(key));
    reads.set(key, read);
    return read;
}
