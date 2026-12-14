/* The health check's limits and defaults (#4230, the operator; Backend's #4175 step 2 API; the fields are team_health_fields.js): a team's health check on or off and its interval,
 * who receives it, the all-clear line, the default reviewers, and each automatic rule on or off with its numbers. The values are the "health"
 * object of GET and PUT /api/board/{project}/settings (PUT replaces the whole object, Operator only, and the server clamps every value and
 * refuses a recipient who is not a member of the team). Through Coral Hub the server leaves "health" out of the GET, and then there is no tab.
 *
 * The inputs' limits are the server's clamps (HEALTH_LIMITS mirrors internal/board/health_settings.go); the form saves on its own, not with the
 * main Save bar, and a field the form does not know (a rule the server added) is sent back as it was read. Since PUT replaces the whole
 * object, Save reads it again first and changes only what the person changed (#4423): a rule another client changed while the tab was
 * open keeps that change. */

export const HEALTH_LIMITS = { recommendGrace: [1, 9], minutes: [5, 1440], nudges: [1, 5], reviewers: 8, goalTasks: [5, 500], landingWait: [15, 10080], releaseWait: [60, 43200], checkWait: [5, 10080], dialogTimeout: [10, 1440] }; // landingWait: the landing alert's wait, in minutes (#8947)

// The server's defaults (DefaultHealthSettings); held_notice is the Lead's #4225 field, filled in only when the server returns it.
export const HEALTH_DEFAULTS = {
    on: true, interval_min: 10, heartbeat_min: 0, recipient: '', all_clear: true, default_reviewers: [], reviewer_pool: [], // the check is on for a new team (#14091, reverses #4962); a team that stored off keeps it
    auto_delegate: { on: true },
    review: { required: false }, // completing code without a review is allowed until the team turns this on (task #26306)
    claim_nudge: { on: true, after_min: 10, nudges: 2 },
    status_nudge: { on: true, after_min: 20, escalate_after_min: 10 },
    mention_renudge: { on: true, after_min: 10 },
    held_notice: { on: true, after_min: 10 },
    busy_no_task: { on: true, after_min: 10 }, post_no_task: { on: true }, upload_no_task: { on: true }, // work done off the books (#7793)
    goal_size: { on: true, limit: 15 }, // a goal with too many tasks (#7808)
    compact_context: { on: true, threshold_k: 225, orchestrator: true, trigger: 'threshold', method: 'compact' }, // an idle agent's large context is compacted (#14849)
    assign_limit: 3, // the most waiting tasks an agent may have before assigning it another is refused (#14862)
    park_limit: 3, // the most parked tasks an agent may hold before parking another is refused (#15362)
    goal_done_action: 'nothing',
    stale_sweep_hours: 12, // the stale-task sweep to the orchestrator, every this many hours, 0 off (#14863)
    goals_ready: { on: true, wait_min: 30, nudge: '' }, unowned_tasks: { on: true, wait_min: 15, nudge: '' }, // two more lines of the check (Goal #80, #8975): on unless a team turns them off
    release: { on: false, branch: 'main', tag_pattern: 'v*', wait_min: 1440, nudge: '' }, // the branch is past its newest release tag (Goal #80, #8948): off until a team turns it on
    landing: { on: false, branch: 'main', wait_min: 120, nudge: '' }, // done work that has not landed on the branch (Goal #80, #8947): off until a team turns it on
    dialog_timeout: { on: false, after_min: 15 }, // close a dialog nobody answered, the safe way (goal #14): off until the Operator turns it on
    auto_recommend: { on: false, grace_min: 3 }, // a question's Recommended option picked for the agent (goal #14 (B)): off until the operator turns it on
    ask_reminder: { on: true, after_min: 15 }, // a question (post --ask) the member it asks has not answered (#7794): reminded whether or not the check is on
};
