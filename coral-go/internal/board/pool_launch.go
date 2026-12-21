// A pool that starts a worker when none is free (goal #474, Pools 4): the settings, and the record that keeps one launch to one task.

package board

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/timefmt"
)

var ErrPoolTemplate = errors.New("a pool's template must be one of the team's approved workers (coral-board worker list)")

func (s *Store) ensurePoolLaunchSchema(ctx context.Context) error {
	for _, ddl := range []string{
		`ALTER TABLE board_pools ADD COLUMN template TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE board_pools ADD COLUMN auto_launch INTEGER NOT NULL DEFAULT 0`,
	} {
		if _, err := s.db.ExecContext(ctx, ddl); err != nil && !strings.Contains(err.Error(), "duplicate column") {
			return err
		}
	}
	for _, ddl := range []string{
		// One row per task a launch was started for: the row is written before the launch, so two passes at once never start two workers for one task.
		`CREATE TABLE IF NOT EXISTS board_pool_launches (
			task_id INTEGER PRIMARY KEY,
			board_id TEXT NOT NULL,
			pool_id INTEGER NOT NULL,
			agent TEXT NOT NULL DEFAULT '',
			at TEXT NOT NULL
		)`,
		// The reasons the board has already given for a task that waits, so it says each once.
		`CREATE TABLE IF NOT EXISTS board_pool_notes (
			task_id INTEGER NOT NULL,
			reason TEXT NOT NULL,
			at TEXT NOT NULL DEFAULT '',
			PRIMARY KEY (task_id, reason)
		)`,
	} {
		if _, err := s.db.ExecContext(ctx, ddl); err != nil {
			return err
		}
	}
	return nil
}

// SetPoolLaunch sets a pool's template ("" clears it) and its auto-launch switch. A template must be one of the team's workers; auto-launch needs a template.
func (s *Store) SetPoolLaunch(ctx context.Context, board string, id int64, template *string, autoLaunch *bool) (*Pool, error) {
	p, err := s.GetPool(ctx, board, id)
	if err != nil {
		return nil, err
	}
	tpl, auto := p.Template, p.AutoLaunch
	if template != nil {
		tpl = strings.TrimSpace(*template)
		if tpl != "" {
			w, err := s.GetWorker(ctx, board, tpl)
			if errors.Is(err, ErrWorkerNotFound) {
				return nil, ErrPoolTemplate
			}
			if err != nil {
				return nil, err
			}
			tpl = w.Name
		}
	}
	if autoLaunch != nil {
		auto = *autoLaunch
	} else if tpl != p.Template {
		auto = false // another worker than the one the switch was turned on for: it is turned on again, by the Operator, for this one
	}
	if tpl == "" {
		auto = false // nothing to start
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE board_pools SET template = ?, auto_launch = ? WHERE id = ? AND board_id = ?`, tpl, auto, id, board); err != nil {
		return nil, err
	}
	return s.GetPool(ctx, board, id)
}

// WaitingPoolTask is a ready task that is still in its pool after a routing pass (nobody was free), with the pool's launch settings and members.
type WaitingPoolTask struct {
	Task       *Task
	PoolID     int64
	Pool       string
	Builtin    bool
	Template   string
	AutoLaunch bool
	Members    []string
}

// WaitingPoolTasks lists, highest priority first then oldest, the tasks that wait in a pool that names a template, and have no launch started yet. It is read after a routing pass, so these are the tasks nobody
// free could take.
func (s *Store) WaitingPoolTasks(ctx context.Context, project string) ([]WaitingPoolTask, error) {
	var rows []struct {
		ID         int64  `db:"id"`
		PoolID     int64  `db:"pool_id"`
		Pool       string `db:"name"`
		Builtin    bool   `db:"builtin"`
		Template   string `db:"template"`
		AutoLaunch bool   `db:"auto_launch"`
	}
	if err := s.db.SelectContext(ctx, &rows,
		`SELECT board_tasks.id, p.id AS pool_id, p.name, p.builtin, p.template, p.auto_launch FROM board_tasks
		 JOIN board_task_pools tp ON tp.task_id = board_tasks.id
		 JOIN board_pools p ON p.id = tp.pool_id AND p.board_id = board_tasks.board_id
		 WHERE board_tasks.board_id = ? AND p.template <> '' AND board_tasks.status = 'pending' AND COALESCE(board_tasks.assigned_to, '') = ''
		 AND NOT `+parkedSQL+` AND NOT `+heldSQL+`
		 AND NOT EXISTS (SELECT 1 FROM board_pool_launches l WHERE l.task_id = board_tasks.id)
		 ORDER BY CASE board_tasks.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, board_tasks.created_at, board_tasks.id`, project); err != nil {
		return nil, err
	}
	var out []WaitingPoolTask
	for _, r := range rows {
		task, err := s.getTaskByID(ctx, project, r.ID)
		if err != nil {
			return nil, err
		}
		p, err := s.getPool(ctx, s.db, project, r.PoolID)
		if err != nil {
			return nil, err
		}
		out = append(out, WaitingPoolTask{Task: task, PoolID: r.PoolID, Pool: r.Pool, Builtin: r.Builtin, Template: r.Template, AutoLaunch: r.AutoLaunch, Members: p.Members})
	}
	return out, nil
}

// ClaimPoolLaunch records that a worker is about to be started for the task; false when one already was (the task has had its one launch).
func (s *Store) ClaimPoolLaunch(ctx context.Context, project string, taskID, poolID int64) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO board_pool_launches(task_id, board_id, pool_id, at) VALUES (?, ?, ?, ?)`, taskID, project, poolID, nowUTC())
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ReleasePoolLaunch takes the record back: the launch did not happen, so the task may try again.
func (s *Store) ReleasePoolLaunch(ctx context.Context, taskID int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM board_pool_launches WHERE task_id = ?`, taskID)
	return err
}

// NotePoolWait is true the first time a reason is given for a task, so the board says it once.
func (s *Store) NotePoolWait(ctx context.Context, taskID int64, reason string) bool {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO board_pool_notes(task_id, reason, at) VALUES (?, ?, ?)`, taskID, reason, nowUTC())
	if err != nil {
		return false
	}
	n, _ := res.RowsAffected()
	return n > 0
}

// GivePoolTaskToLaunched hands the task to the worker Coral started for it and puts that worker in the pool (a custom pool; Team's members are the board's), then returns the task as it is now. nil: the task
// had been taken meanwhile.
func (s *Store) GivePoolTaskToLaunched(ctx context.Context, project string, taskID, poolID int64, agent, pool, template string) (*Task, error) {
	p, err := s.getPool(ctx, s.db, project, poolID)
	if err != nil {
		return nil, err
	}
	if !p.Builtin {
		if _, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO board_pool_members(pool_id, subscriber_id) VALUES (?, ?)`, poolID, agent); err != nil {
			return nil, err
		}
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE board_pool_launches SET agent = ? WHERE task_id = ?`, agent, taskID); err != nil {
		return nil, err
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE board_tasks SET assigned_to = ?, claimed_at = NULL, session_id = NULL
		 WHERE id = ? AND board_id = ? AND status = 'pending' AND COALESCE(assigned_to, '') = ''`, agent, taskID, project)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, nil
	}
	if err := noteStep(ctx, s.db, project, taskID, StepAssigned, PoolActor, agent, "launched from template "+template+" for pool "+pool); err != nil {
		return nil, err
	}
	t, err := s.getTaskByID(ctx, project, taskID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return t, err
}

// PoolNoteWithin is true when the reason was given for the task less than d ago: a sleeping member Coral woke for it is still starting, so no worker is launched meanwhile.
func (s *Store) PoolNoteWithin(ctx context.Context, taskID int64, reason string, d time.Duration) bool {
	var at string
	if err := s.db.GetContext(ctx, &at, `SELECT at FROM board_pool_notes WHERE task_id = ? AND reason = ?`, taskID, reason); err != nil {
		return false
	}
	t, err := time.Parse(timefmt.Layout, at)
	return err == nil && time.Since(t) < d
}
