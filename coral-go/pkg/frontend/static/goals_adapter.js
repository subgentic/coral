/* The one place the goals routes' JSON becomes the Goals view's model (#7113): when #7087's shape is fixed or changes, this file is the only change. The view reads only what these functions return.
 * Field names follow the #7078 design note and the Orchestrator's list: id, title, outcome, done_when, state, blocked_on, driver, updated_at, rollup {done, active, blocked, queued}, and for a goal
 * Nothing here throws on a missing field: a goal with fewer fields shows less, never nothing. No imports. */
const text = (v) => (typeof v === 'string' ? v : '');
const count = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };

/** One goal from the list or show route. */
export function toGoal(g) {
    const r = (g && g.rollup) || {};
    return {
        id: Number(g && g.id) || 0,
        title: text(g && g.title),
        outcome: text(g && g.outcome),
        doneWhen: text(g && (g.done_when ?? g.doneWhen)),
        state: text(g && g.state).toLowerCase(),
        blockedOn: text(g && (g.blocked_on ?? g.blockedOn)),
        driver: text(g && g.driver),
        ...(text(g && g.target_release) ? { release: text(g.target_release) } : {}), // the release the goal is planned for (its tasks follow it); read-only on the goal page
        images: Array.isArray(g && g.images) ? g.images.map(i => ({ hex: text(i && i.hex), name: text(i && i.name) })).filter(i => /^[0-9a-f]{64}$/.test(i.hex)) : [], // the pictures the goal was made with, in the order sent (#11653)
        updatedAt: text(g && (g.updated_at ?? g.updatedAt)),
        closedBy: text(g && g.closed_by), closedReason: text(g && g.closed_reason),
        madeByOrchestrator: !!(g && g.made_by_orchestrator), // the team's Orchestrator wrote this goal itself (#11887)
        newComments: count(g && g.new_comments), // agents replied in the Operator's comment threads on this goal and they have not opened them (#12073)
        toldAt: text(g && g.orchestrator_told_at), // when the team's Orchestrator was told this goal was made (#11866); '' when nobody was
        ...(count(g && (g.moved_open ?? g.movedOpen)) ? { movedOpen: count(g.moved_open ?? g.movedOpen) } : {}),
        rollup: { done: count(r.done), active: count(r.active), blocked: count(r.blocked), queued: count(r.queued) },
    };
}

const newestFirst = (a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || b.id - a.id;

/** The list route's answer: an array of goals, or {goals: [...], next_cursor, require_goal}. Newest activity first. `cursor` is what continues the list ('' on the last page, #7239). */
export function toGoalList(json) {
    const rows = Array.isArray(json) ? json : (json && Array.isArray(json.goals) ? json.goals : []);
    const goals = rows.map(toGoal).sort(newestFirst);
    const none = json && !Array.isArray(json) ? json.no_goal_open ?? json.noGoalOpen : undefined; // open tasks that serve no goal; null while the route does not say
    return { goals, requireGoal: !!(json && !Array.isArray(json) && (json.require_goal ?? json.requireGoal)), cursor: text(json && !Array.isArray(json) ? json.next_cursor : ''), noGoalOpen: Number.isFinite(Number(none)) && none !== null && none !== '' ? count(none) : null };
}

/** Two pages of the list as one: the goals of both, newest activity first, and the second's cursor. */
export function mergeGoalLists(a, b) {
    return { goals: a.goals.concat(b.goals).sort(newestFirst), requireGoal: a.requireGoal || b.requireGoal, cursor: b.cursor, noGoalOpen: a.noGoalOpen ?? b.noGoalOpen };
}

/** One task of a goal (the tasks route filtered by goal). `session` is filled by the view from the live list, not by the route. */
export function toTask(t) {
    return {
        id: Number(t && t.id) || 0,
        title: text(t && t.title),
        assignee: text(t && (t.assigned_to ?? t.assignee)),
        workedBy: text(t && t.worked_by), // who did the work (the server's field): the author of a reviewed task, not the orchestrator it was handed to
        state: text(t && (t.status ?? t.state)).toLowerCase(),
        statusLine: text(t && (t.status_line ?? t.statusLine)), // the task row has none today (#7087): empty, and the view draws nothing
        sessionId: text(t && (t.session_id ?? t.sessionId)), // the agent session that claimed it, when there is one
        raw: t,
    };
}

/** The tasks route's answer: an array, or {tasks: [...]}. */
export function toTaskList(json) {
    const rows = Array.isArray(json) ? json : (json && Array.isArray(json.tasks) ? json.tasks : []);
    return rows.map(toTask).sort((a, b) => a.id - b.id);
}

/** A page of a goal's tasks: the rows and the cursor that continues them ('' when there is no more; today the route answers every task up to its cap with no cursor, and a cursor is followed when it comes). */
export function toTaskPage(json) {
    return { rows: toTaskList(json), cursor: text(json && !Array.isArray(json) ? json.next_cursor : '') };
}

/** The states the list route is asked for: it answers only the open ones (proposed, active, blocked) by default, and the view's chips include Done and Dropped. */
export const LIST_PATH = '/goals?state=proposed,active,blocked,done,dropped&limit=200';

/** A refused or failed answer: the route's {error: sentence, code: word}. */
export function errorOf(json) {
    return { code: text(json && json.code), message: text(json && (json.error || json.message)) };
}

/** The people a goal can be driven by: this board's subscribers (the route refuses a driver that is not one), the Orchestrator first. The value is the subscriber's id (what the route checks), the label its role and id. */
export function toDrivers(json) {
    const rows = Array.isArray(json) ? json : [];
    const out = rows.map(s => ({ id: text(s && s.subscriber_id), role: text(s && s.job_title) })).filter(s => s.id);
    const seen = new Set();
    return out.filter(s => !seen.has(s.id) && seen.add(s.id)).map(s => ({ id: s.id, label: s.role && s.role !== s.id ? `${s.role} (${s.id})` : s.id, orchestrator: /orchestrator/i.test(s.role || s.id) }))
        .sort((a, b) => Number(b.orchestrator) - Number(a.orchestrator));
}

/** The body the create route takes; `by` is the writer (the dashboard writes as the Operator). */
export function createBody({ title, description, doneWhen, driver, images, by, backlog = false }) {
    const body = { title: String(title || '').trim() };
    if (String(description || '').trim()) body.outcome = String(description).trim(); // the Description is the goal's outcome (#11653)
    if (Array.isArray(images) && images.length) body.images = images.slice();
    if (by) body.subscriber_id = by;
    if (String(doneWhen || '').trim()) body.done_when = String(doneWhen).trim();
    if (String(driver || '').trim()) body.driver = String(driver).trim();
    if (backlog) body.state = 'proposed'; // straight into the backlog (#23898)
    return body;
}
