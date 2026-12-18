/* Shared by the lazy desktop and phone Teams views: asleep/archived members are never ready or part of the awake total. */
export function teamActivity(agents) {
    const live = agents.filter(s => !s.archived && !s.team_archived), awake = live.filter(s => !s.sleeping);
    return { awake: awake.length, working: awake.filter(s => s.working).length, onTask: awake.filter(s => s.board_task && s.board_task.id).length,
        ready: awake.filter(s => !s.working && !s.waiting_for_input).length, asleep: live.length - awake.length };
}
export function teamActivityText(counts, needs, withTotal = false) {
    return [`${counts.working}${withTotal ? '/' + counts.awake : ''} working`, needs ? `${needs} needs you` : `${counts.ready} ready`,
        counts.asleep ? `${counts.asleep} asleep` : ''].filter(Boolean).join(' · ');
}
