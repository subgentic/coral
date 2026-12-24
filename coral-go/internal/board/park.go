package board

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"strings"
	"time"
)

// Parking a task (#4175 step 3): the orchestrator or the Operator sets a task aside on purpose
// (waiting on the operator, a date, another team), with a reason and an optional end. A parked
// task raises no stale reminder, no claim or status nudge and no item in the orchestrator's
// check, until it is unparked or its end passes. It is two columns, not a status: the task keeps
// its status, owner and review state. Who may park is the route's decision (Security's #4176
// rule 19); the reason is stored cleaned by the caller (rule 2).

// parkedSQL is true for a parked task: a reason, and no end or an end still to come.
const parkedSQL = `(parked_reason IS NOT NULL AND (parked_until IS NULL OR parked_until > ` + timefmt.SQLNow + `))`

// parkedSQLOf is parkedSQL for a query that aliases board_tasks (alias "t" gives t.parked_reason): the same test, its columns qualified.
func parkedSQLOf(alias string) string {
	return "(" + alias + ".parked_reason IS NOT NULL AND (" + alias + ".parked_until IS NULL OR " + alias + ".parked_until > " + timefmt.SQLNow + "))"
}

// The most parked tasks one agent may hold is the team's park_limit setting (DefaultParkLimit, #15362; first a fixed 2, #11660 the Operator's rule): parking is for work that waits on something outside the agent's hands, not a place to put work it will not do now
// (that is ReleaseTask). Parks made before a cap or over it are left as they are and reported; only a new park is refused, and --force parks anyway.

// ErrParkCap is a park that would take an agent past the team's limit.
type ErrParkCap struct {
	Assignee string
	Held     int
	Limit    int
}

func (e *ErrParkCap) Error() string {
	return fmt.Sprintf("%s already holds %d parked tasks (this team's limit is %d): release one to the queue or finish one, or park anyway with --force", e.Assignee, e.Held, e.Limit)
}

// ErrNotParkable is a task that is finished (completed or cancelled): there is nothing to park.
var ErrNotParkable = errors.New("only an open task can be parked")

// ErrReservedParkReason is a park whose reason is the backlog's word (#21746): backlog is made only by SetBacklog (task add --later), because a task parked with that reason would be claimable by number.
var ErrReservedParkReason = errors.New("the reason \"" + BacklogReason + "\" is the backlog's: use a real reason, or put the task in the backlog with task add --later")

// Parked reports whether the task is parked at now.
func (t *Task) Parked(now time.Time) bool {
	if t == nil || t.ParkedReason == nil {
		return false
	}
	if t.ParkedUntil == nil || *t.ParkedUntil == "" {
		return true
	}
	until, err := time.Parse(time.RFC3339, *t.ParkedUntil)
	return err != nil || until.After(now)
}

// ParkTask parks a task with a reason (already cleaned) until until (zero: until unparked). A task that is not parked yet and has an owner who already holds the team's park limit of parked tasks is refused (*ErrParkCap)
// unless force; changing the reason or the end of a task that is parked already is never refused, whatever the owner holds.
func (s *Store) ParkTask(ctx context.Context, project string, id int64, reason string, until time.Time) (*Task, error) {
	t, _, err := s.ParkTaskForce(ctx, project, id, reason, until, false)
	return t, err
}

// ParkTaskForce is ParkTask with the limit overridable (--force). forcedPast is the number of parks the agent already held when a forced park went past the limit (0: it did not), for the board line that tells the Operator.
func (s *Store) ParkTaskForce(ctx context.Context, project string, id int64, reason string, until time.Time, force bool) (*Task, int, error) {
	if strings.EqualFold(strings.TrimSpace(reason), BacklogReason) {
		return nil, 0, ErrReservedParkReason
	}
	limit := s.GetHealthSettings(ctx, project).ParkLimit
	var end any
	if !until.IsZero() {
		end = until.UTC().Format(timefmt.Layout)
	}
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback()
	var cur struct {
		Status   string  `db:"status"`
		Assignee *string `db:"assigned_to"`
		Parked   bool    `db:"parked"`
	}
	if err := tx.GetContext(ctx, &cur, `SELECT status, assigned_to, `+parkedSQL+` AS parked FROM board_tasks WHERE board_id = ? AND id = ?`, project, id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, 0, sql.ErrNoRows
		}
		return nil, 0, err
	}
	if cur.Status == "completed" || cur.Status == "cancelled" {
		return nil, 0, fmt.Errorf("%w: #%d is %s", ErrNotParkable, id, cur.Status)
	}
	forcedPast := 0
	if !cur.Parked && cur.Assignee != nil && *cur.Assignee != "" {
		var held int
		if err := tx.GetContext(ctx, &held, `SELECT COUNT(*) FROM board_tasks WHERE board_id = ? AND id != ? AND LOWER(assigned_to) = LOWER(?) AND status NOT IN ('completed', 'cancelled') AND `+parkedSQL+` AND parked_reason != '`+BacklogReason+`'`, project, id, *cur.Assignee); err != nil {
			return nil, 0, err
		}
		if held >= limit {
			if !force {
				return nil, 0, &ErrParkCap{Assignee: *cur.Assignee, Held: held, Limit: limit}
			}
			forcedPast = held
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE board_tasks SET parked_reason = ?, parked_until = ?, parked_at = CASE WHEN `+parkedSQL+` THEN COALESCE(parked_at, ?) ELSE ? END
		WHERE board_id = ? AND id = ?`, reason, end, nowUTC(), nowUTC(), project, id); err != nil {
		return nil, 0, err
	}
	if err := tx.Commit(); err != nil {
		return nil, 0, err
	}
	task, err := s.GetTask(ctx, project, id)
	return task, forcedPast, err
}

// ErrNotReleasable is a task that cannot go back to the queue: it is finished, awaiting review, or not there.
var ErrNotReleasable = errors.New("only an open task that is not under review can be released")

// ReleaseTask puts "not now" work back in the queue instead of parking it (#11660): the task goes to pending, its claim and any park are cleared, and it is unassigned unless keepAssigned (then its owner keeps it and
// claims it again when ready). Who may release is the route's decision.
func (s *Store) ReleaseTask(ctx context.Context, project string, id int64, keepAssigned bool) (*Task, error) {
	var was sql.NullString // who gives it up: a task from a named pool goes back there, and is not routed straight back to them (#29022)
	_ = s.db.GetContext(ctx, &was, `SELECT assigned_to FROM board_tasks WHERE id = ? AND board_id = ?`, id, project)
	res, err := s.db.ExecContext(ctx, `UPDATE board_tasks
		SET status = CASE WHEN status = 'blocked' THEN 'blocked' ELSE 'pending' END, assigned_to = CASE WHEN ? THEN assigned_to ELSE NULL END, claimed_at = NULL, session_id = NULL, parked_reason = NULL, parked_until = NULL, parked_at = NULL
		WHERE id = ? AND board_id = ? AND status IN ('pending', 'in_progress', 'blocked') AND NOT EXISTS (SELECT 1 FROM task_workflows w WHERE w.task_id = board_tasks.id AND json_extract(w.data, '$.completion_review') IS NOT NULL)`,
		keepAssigned, id, project)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		if t, gerr := s.GetTask(ctx, project, id); gerr != nil || t == nil {
			return nil, sql.ErrNoRows
		}
		if s.submissionNotHandedOn(ctx, id) {
			return nil, fmt.Errorf("%w: #%d: %s", ErrNotReleasable, id, notHandedOnHint)
		}
		return nil, fmt.Errorf("%w: #%d", ErrNotReleasable, id)
	}
	if !keepAssigned {
		if err := s.returnToLastPool(ctx, project, id, was.String); err != nil {
			return nil, err
		}
	}
	return s.GetTask(ctx, project, id)
}

// ParkedSince is the time each parked task of the project was parked, by task id, for the tasks given (a park made before the time was recorded is not there).
func (s *Store) ParkedSince(ctx context.Context, project string) (map[int64]time.Time, error) {
	var rows []struct {
		ID int64  `db:"id"`
		At string `db:"parked_at"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT id, parked_at FROM board_tasks WHERE board_id = ? AND parked_at IS NOT NULL AND `+parkedSQL, project); err != nil {
		return nil, err
	}
	out := make(map[int64]time.Time, len(rows))
	for _, r := range rows {
		if t, err := time.Parse(time.RFC3339, r.At); err == nil {
			out[r.ID] = t
		}
	}
	return out, nil
}

// UnparkTask clears a task's parking. A task in progress takes its owner's active-task slot back (#7819); when the owner has claimed another task meanwhile and holds the slot, the unparked task
// goes back to pending (the owner is kept) instead, so a member never has two tasks in progress: it is claimed next, after the one in hand.
func (s *Store) UnparkTask(ctx context.Context, project string, id int64) (*Task, error) {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `UPDATE board_tasks SET parked_reason = NULL, parked_until = NULL, parked_at = NULL WHERE board_id = ? AND id = ?`, project, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, sql.ErrNoRows
	}
	if _, err := tx.ExecContext(ctx, `UPDATE board_tasks SET status = 'pending' WHERE board_id = ? AND id = ? AND status = 'in_progress' AND assigned_to IS NOT NULL AND assigned_to != ''
		AND EXISTS (SELECT 1 FROM board_tasks o WHERE o.board_id = board_tasks.board_id AND o.assigned_to = board_tasks.assigned_to AND o.id != board_tasks.id AND o.`+holdsSlotSQL+`)`, project, id); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetTask(ctx, project, id)
}

// lapsedParkSQL is true for a task whose parking has an end that has passed: it is parked no more (parkedSQL), so it holds its owner's slot again without anything having run.
const lapsedParkSQL = `(parked_reason IS NOT NULL AND parked_until IS NOT NULL AND parked_until <= ` + timefmt.SQLNow + `)`

// ReleaseLapsedParks gives a task in progress whose timed park has ended its owner's slot back, as UnparkTask does for a park lifted by hand (#11659): the parking is cleared, and when the owner holds
// another task meanwhile the task goes back to pending (the owner is kept) instead, so a member never has two tasks in progress. Several lapsed parks of one owner keep the oldest claim and requeue
// the rest. project "" releases every board. It returns how many tasks were requeued.
func (s *Store) ReleaseLapsedParks(ctx context.Context, project string) (int, error) {
	q := `SELECT id, board_id FROM board_tasks WHERE status = 'in_progress' AND assigned_to IS NOT NULL AND assigned_to != '' AND ` + lapsedParkSQL
	var args []any
	if project != "" {
		q += ` AND board_id = ?`
		args = append(args, project)
	}
	q += ` ORDER BY claimed_at, id`
	type lapsed struct {
		ID    int64  `db:"id"`
		Board string `db:"board_id"`
	}
	var rows []lapsed
	if err := s.reader().SelectContext(ctx, &rows, q, args...); err != nil || len(rows) == 0 {
		return 0, err
	}
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	requeued := 0
	for _, r := range rows {
		if _, err := tx.ExecContext(ctx, `UPDATE board_tasks SET parked_reason = NULL, parked_until = NULL WHERE board_id = ? AND id = ? AND `+lapsedParkSQL, r.Board, r.ID); err != nil {
			return 0, err
		}
		res, err := tx.ExecContext(ctx, `UPDATE board_tasks SET status = 'pending' WHERE board_id = ? AND id = ? AND status = 'in_progress'
			AND EXISTS (SELECT 1 FROM board_tasks o WHERE o.board_id = board_tasks.board_id AND o.assigned_to = board_tasks.assigned_to AND o.id != board_tasks.id AND o.`+holdsSlotSQL+`)`, r.Board, r.ID)
		if err != nil {
			return 0, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			requeued += int(n)
		}
	}
	err = tx.Commit()
	s.scopeWrote(ctx) // a read scope's snapshot is from before these releases (read_scope.go)
	return requeued, err
}
