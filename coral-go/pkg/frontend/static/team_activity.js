/* Shared by the lazy desktop and phone Teams views: asleep/archived members are never ready or part of the awake total. */
import { sessionStateInfo, SESSION_STATES } from './session_state.js';
/* A member as its own row reads it: a Codex agent at a permission footer whose terminal shows work is Working there (display_activity_hint.js), so it is working here too,
 * not an uncounted one that left the desktop team row saying Idle (task #28044); one that needs you is not ready. The phone view maps its members the same way before it calls this: reading a member twice gives the same answer. */
const asRowReads = s => { const i = sessionStateInfo(s); return { ...s, working: i.key === 'working' || i.key === 'compacting', waiting_for_input: SESSION_STATES[i.key]?.attention || s.waiting_for_input }; };
export function teamActivity(rows) {
    const agents = rows.map(asRowReads), live = agents.filter(s => !s.archived && !s.team_archived), awake = live.filter(s => !s.sleeping);
    return { awake: awake.length, working: awake.filter(s => s.working).length, onTask: awake.filter(s => s.board_task && s.board_task.id).length,
        ready: awake.filter(s => !s.working && !s.waiting_for_input).length, asleep: live.length - awake.length };
}
export function teamActivityText(counts, needs, withTotal = false) {
    return [`${counts.working}${withTotal ? '/' + counts.awake : ''} working`, needs ? `${needs} needs you` : `${counts.ready} ready`,
        counts.asleep ? `${counts.asleep} asleep` : ''].filter(Boolean).join(' · ');
}
