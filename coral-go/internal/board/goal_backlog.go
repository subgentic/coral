package board

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
)

// The backlog of goals (#23898, Operator 2026-12-03: "lets have proposed goals be real backlogs"). A goal in the proposed state is the Operator's backlog. A task may be added to it and assigned, but it
// is HELD: no assignment notice, no claim, no health check counts it, it is no agent's current task. Nothing is stored on the task: it is held while it is not started and its goal is proposed, so a
// goal that is started, or a task moved off it, frees the task with no second write. A review task is never held: it reviews work that was done.
//
// Not the per-task backlog (backlog.go), which parks one task for later and leaves it claimable by number.

// heldSQLOf is true for a held task; alias names the board_tasks row in the query.
func heldSQLOf(alias string) string {
	return strings.ReplaceAll(heldSQL, "board_tasks.", alias+".")
}

// heldSQL is heldSQLOf for a query that reads board_tasks under its own name.
const heldSQL = `(board_tasks.status IN ('pending', 'blocked', 'draft')
	AND EXISTS (SELECT 1 FROM board_goals hg WHERE hg.id = board_tasks.goal_id AND hg.board_id = board_tasks.board_id AND hg.state = 'proposed')
	AND NOT EXISTS (SELECT 1 FROM task_workflows hw WHERE hw.task_id = board_tasks.id AND CASE WHEN json_valid(hw.data) THEN COALESCE(json_extract(hw.data, '$.review_of'), 0) ELSE 0 END > 0))`

// Quiet reports whether nobody is to be told or nudged about the task at now: it is parked, held in a backlog goal, or its start time (not_before, task #29401) has not come.
func (t *Task) Quiet(now time.Time) bool {
	return t != nil && (t.GoalHeld || t.Parked(now) || t.NotYet(now))
}

// BacklogGoalWords is the sentence a claim or a nudge of a held task is refused with.
func BacklogGoalWords(goalID int64) string {
	return fmt.Sprintf("goal #%d is in the backlog; it starts when the Operator starts the goal", goalID)
}

// HeldRefusal is the refusal of an action on a held task, nil for any other task.
func HeldRefusal(t *Task) error {
	if t == nil || !t.GoalHeld || t.GoalID == nil {
		return nil
	}
	return fmt.Errorf("task #%d is held: %s", t.ID, BacklogGoalWords(*t.GoalID))
}

// workUnderWay refuses a goal's move to the backlog while a task of it is in progress or in review, naming them.
func workUnderWay(ctx context.Context, tx *sqlx.Tx, board string, goalID int64) error {
	var rows []struct {
		ID       int64   `db:"id"`
		Status   string  `db:"status"`
		Assignee *string `db:"assigned_to"`
	}
	if err := tx.SelectContext(ctx, &rows, `SELECT id, status, assigned_to FROM board_tasks WHERE board_id = ? AND goal_id = ? AND status IN ('in_progress', 'review_pending') ORDER BY id`, board, goalID); err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}
	var names []string
	for i, r := range rows {
		if i == 5 {
			names = append(names, fmt.Sprintf("and %d more", len(rows)-5))
			break
		}
		what := "in progress"
		if r.Status == "review_pending" {
			what = "in review"
		}
		if r.Assignee != nil && *r.Assignee != "" {
			what += " with " + *r.Assignee
		}
		names = append(names, fmt.Sprintf("#%d is %s", r.ID, what))
	}
	return &GoalError{ErrGoalWorkUnderWay.Code, fmt.Sprintf("goal #%d cannot go to the backlog while work on it is under way: %s", goalID, strings.Join(names, ", "))}
}

// ReleasedTask is a held task that its goal's start (or its own move off a backlog goal) freed: the one whose assignee is now told.
type ReleasedTask struct {
	TaskID   int64  `db:"id" json:"task_id"`
	Assignee string `db:"assigned_to" json:"assignee"`
}

// heldAssignedTasks is the goal's assigned tasks that a start frees, in task order: not started, not parked on their own, with an owner. Read before the goal's state changes, in the same transaction.
func heldAssignedTasks(ctx context.Context, tx *sqlx.Tx, board string, goalID int64) ([]ReleasedTask, error) {
	var out []ReleasedTask
	err := tx.SelectContext(ctx, &out, `SELECT id, assigned_to FROM board_tasks WHERE board_id = ? AND goal_id = ? AND assigned_to IS NOT NULL AND assigned_to != '' AND status IN ('pending', 'blocked')
		AND NOT `+parkedSQL+` AND `+heldSQL+` ORDER BY id`, board, goalID)
	return out, err
}

// BacklogMove is what a goal's start, or its move to the backlog, did: the tasks it freed or held, and whether the team's Orchestrator was told.
type BacklogMove struct {
	ToBacklog bool `json:"to_backlog"`
	// Held: the goal's open tasks that are held now (a move to the backlog); Owners are the ones assigned among them.
	Held   []int64        `json:"held,omitempty"`
	Owners []ReleasedTask `json:"owners,omitempty"`
	// Unassigned: the tasks a start freed that have no owner: they wait in the team's queue.
	Unassigned int `json:"unassigned,omitempty"`
	// Orchestrator: the one that was told, "" when nobody was (set by the route).
	Orchestrator string `json:"orchestrator,omitempty"`
}

// backlogMove counts, after the goal's new state is written, what the move did to its tasks. released is what heldAssignedTasks read before a start.
func backlogMove(ctx context.Context, tx *sqlx.Tx, board string, goalID int64, toBacklog bool, released []ReleasedTask) (*BacklogMove, error) {
	m := &BacklogMove{ToBacklog: toBacklog}
	if toBacklog {
		if err := tx.SelectContext(ctx, &m.Held, `SELECT id FROM board_tasks WHERE board_id = ? AND goal_id = ? AND NOT `+parkedSQL+` AND `+heldSQL+` ORDER BY id`, board, goalID); err != nil {
			return nil, err
		}
		owners, err := heldAssignedTasks(ctx, tx, board, goalID)
		m.Owners = owners
		return m, err
	}
	m.Owners = released
	err := tx.GetContext(ctx, &m.Unassigned, `SELECT COUNT(*) FROM board_tasks WHERE board_id = ? AND goal_id = ? AND (assigned_to IS NULL OR assigned_to = '') AND status IN ('pending', 'blocked') AND NOT `+parkedSQL, board, goalID)
	return m, err
}

// parkHeldTasks puts the held tasks of a backlog goal that is being closed into each task's own backlog (backlog.go): closing a goal must not hand its unstarted work to whoever claims next.
func parkHeldTasks(ctx context.Context, tx *sqlx.Tx, board string, goalID int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE board_tasks SET parked_reason = ?, parked_until = NULL, parked_at = ? WHERE board_id = ? AND goal_id = ? AND NOT `+parkedSQL+` AND `+heldSQL, BacklogReason, nowUTC(), board, goalID)
	return err
}
