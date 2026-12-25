package board

import (
	"context"
	"errors"
	"time"

	"github.com/subgentic/coral/internal/timefmt"
)

// A task's earliest start and handoff deadline (task #29401, from the audit of #29393). A task made for later used to nudge its assignee at once, and the health check then escalated to the orchestrator for a
// task nobody was meant to start yet. Two optional times fix that:
//
//	not_before         the earliest the task may start (task add --start-after). Before it: no claim nudge, no stale or wait reminder, never offered to a bare "task claim"; it counts as scheduled, not
//	                   ready, against the assignee's limit. At it: exactly one wake of the assignee (or the orchestrator when nobody owns it).
//	handoff_deadline   the time by which someone must have claimed the task (task add --handoff-by). Missed (the task still unclaimed when it passes): exactly one alert to the orchestrator.
//
// Each of the two events is recorded on the task (window_woken_at, deadline_alerted_at), so it happens once however many passes run.

// notYetSQL is true for a task whose earliest start has not come.
const notYetSQL = `(not_before IS NOT NULL AND not_before > ` + timefmt.SQLNow + `)`

// ErrBadSchedule is a start or deadline that makes no sense.
var ErrBadSchedule = errors.New("a start time must be in the future, and a handoff deadline after it")

// NotYet reports whether the task's earliest start is still to come at now.
func (t *Task) NotYet(now time.Time) bool {
	if t == nil || t.NotBefore == nil || *t.NotBefore == "" {
		return false
	}
	at, err := time.Parse(time.RFC3339, *t.NotBefore)
	return err == nil && at.After(now)
}

// ValidateSchedule checks a start and a deadline (a zero time is not set): the start in the future, the deadline in the future and after the start.
func ValidateSchedule(notBefore, deadline, now time.Time) error {
	if !notBefore.IsZero() && !notBefore.After(now) {
		return ErrBadSchedule
	}
	if !deadline.IsZero() && (!deadline.After(now) || (!notBefore.IsZero() && !deadline.After(notBefore))) {
		return ErrBadSchedule
	}
	return nil
}

// SetTaskSchedule sets a task's earliest start and handoff deadline (a zero time clears it) and forgets that either event went out.
func (s *Store) SetTaskSchedule(ctx context.Context, project string, id int64, notBefore, deadline time.Time) error {
	var nb, dl any
	if !notBefore.IsZero() {
		nb = notBefore.UTC().Format(timefmt.Layout)
	}
	if !deadline.IsZero() {
		dl = deadline.UTC().Format(timefmt.Layout)
	}
	_, err := s.db.ExecContext(ctx, `UPDATE board_tasks SET not_before = ?, handoff_deadline = ?, window_woken_at = NULL, deadline_alerted_at = NULL WHERE board_id = ? AND id = ?`, nb, dl, project, id)
	return err
}

// DueTaskWindows lists the open tasks on every board whose start time has come and whose one wake has not gone out: unparked, not held by a goal, not finished.
func (s *Store) DueTaskWindows(ctx context.Context, now time.Time) ([]Task, error) {
	var tasks []Task
	err := s.reader().SelectContext(ctx, &tasks, `SELECT id, board_id, title, status, priority, created_by, assigned_to, created_at, not_before
		FROM board_tasks
		WHERE not_before IS NOT NULL AND window_woken_at IS NULL AND not_before <= ?
		  AND status IN ('pending', 'in_progress')
		  AND NOT `+parkedSQL+` AND NOT `+heldSQL+`
		ORDER BY not_before, id`, now.UTC().Format(timefmt.Layout))
	return tasks, err
}

// MarkWindowWoken records that a task's start wake went out; false when another pass already did.
func (s *Store) MarkWindowWoken(ctx context.Context, project string, id int64, now time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE board_tasks SET window_woken_at = ? WHERE board_id = ? AND id = ? AND window_woken_at IS NULL`, now.UTC().Format(timefmt.Layout), project, id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

// DueMissedDeadlines lists the tasks on every board whose handoff deadline has passed with nobody having claimed them (still pending or blocked, not finished, not parked) and whose alert has not gone out.
func (s *Store) DueMissedDeadlines(ctx context.Context, now time.Time) ([]Task, error) {
	var tasks []Task
	err := s.reader().SelectContext(ctx, &tasks, `SELECT id, board_id, title, status, priority, created_by, assigned_to, created_at, handoff_deadline
		FROM board_tasks
		WHERE handoff_deadline IS NOT NULL AND deadline_alerted_at IS NULL AND handoff_deadline <= ?
		  AND status IN ('pending', 'blocked')
		  AND NOT `+parkedSQL+` AND NOT `+heldSQL+`
		ORDER BY handoff_deadline, id`, now.UTC().Format(timefmt.Layout))
	return tasks, err
}

// MarkDeadlineAlerted records that a task's missed-deadline alert went out; false when another pass already did.
func (s *Store) MarkDeadlineAlerted(ctx context.Context, project string, id int64, now time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE board_tasks SET deadline_alerted_at = ? WHERE board_id = ? AND id = ? AND deadline_alerted_at IS NULL`, now.UTC().Format(timefmt.Layout), project, id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}
