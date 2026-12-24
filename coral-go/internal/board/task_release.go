package board

import (
	"context"
	"fmt"
	"strings"
)

// A task's release label (task #25154, goal #378): target_release is the release a task is planned for (a plain tag such as "v2.1.33", set by hand or by Coral; the word "next" stands for the release whose batch is open and is resolved when the task is approved),
// and shipped_in is the first release tag that holds the change, read from git and never typed. Both are kept beside the task, not in its row, so a database from before has nothing to migrate.

// NextRelease is the target a person may name before a release exists: it is replaced by the open batch's release when the task is approved.
const NextRelease = "next"

func (s *Store) initTaskReleases(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS task_target_release (board_id TEXT NOT NULL, task_id INTEGER NOT NULL, release TEXT NOT NULL, set_by TEXT NOT NULL DEFAULT '', set_at TEXT NOT NULL, PRIMARY KEY (board_id, task_id))`,
		`CREATE INDEX IF NOT EXISTS idx_task_target_release_release ON task_target_release (release)`,
		// what git said: the first release tag that holds the task's change. A tag never moves, so the answer is kept for good.
		`CREATE TABLE IF NOT EXISTS task_shipped (board_id TEXT NOT NULL, task_id INTEGER NOT NULL, release TEXT NOT NULL, found_at TEXT NOT NULL, PRIMARY KEY (board_id, task_id))`,
		`CREATE INDEX IF NOT EXISTS idx_task_shipped_release ON task_shipped (release)`,
		// a task approved before a release tag that none of the matchers found in that tag (#25193): release is the newest tag that was searched. Recording a release for the task clears it.
		`CREATE TABLE IF NOT EXISTS task_release_lost (board_id TEXT NOT NULL, task_id INTEGER NOT NULL, release TEXT NOT NULL, found_at TEXT NOT NULL, PRIMARY KEY (board_id, task_id))`,
	} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

// ValidTargetRelease is the release a person may set: a tag name (v2.1.33), "next", or "" / "none" to clear it. It returns the value to store ("" clears).
func ValidTargetRelease(v string) (string, error) {
	v = strings.TrimSpace(v)
	switch strings.ToLower(v) {
	case "", "none", "clear":
		return "", nil
	case NextRelease:
		return NextRelease, nil
	}
	if !releaseRE.MatchString(v) {
		return "", fmt.Errorf("a release is a tag such as v2.1.33, or next, or none to clear it")
	}
	return v, nil
}

// SetTargetRelease plans a task for a release ("" clears the plan). The task must be on the board.
func (s *Store) SetTargetRelease(ctx context.Context, project string, taskID int64, release, who string) error {
	var n int
	if err := s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, project); err != nil {
		return err
	}
	if n == 0 {
		return fmt.Errorf("task not found")
	}
	if release == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM task_target_release WHERE board_id = ? AND task_id = ?`, project, taskID)
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO task_target_release (board_id, task_id, release, set_by, set_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(board_id, task_id) DO UPDATE SET release = excluded.release, set_by = excluded.set_by, set_at = excluded.set_at`, project, taskID, release, who, nowUTC())
	return err
}

// TargetReleaseOf is a task's plan and who set it ("" when none).
func (s *Store) TargetReleaseOf(ctx context.Context, project string, taskID int64) (release, by string) {
	_ = s.reader().QueryRowxContext(ctx, `SELECT release, set_by FROM task_target_release WHERE board_id = ? AND task_id = ?`, project, taskID).Scan(&release, &by)
	return release, by
}

// RecordShipped keeps the first release tag that holds a task's change. It never overwrites: the first answer is the release.
func (s *Store) RecordShipped(ctx context.Context, project string, taskID int64, release string) error {
	if !releaseRE.MatchString(release) {
		return fmt.Errorf("not a release tag")
	}
	if _, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO task_shipped (board_id, task_id, release, found_at) VALUES (?, ?, ?, ?)`, project, taskID, release, nowUTC()); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM task_release_lost WHERE board_id = ? AND task_id = ?`, project, taskID)
	return err
}

// ReleaseNotFound is the ReleaseState of an approved task that no release tag holds, as far as every matcher (ancestor, same patch, the commits recorded for it, the trailer) could tell.
const ReleaseNotFound = "not_found"

// SetNotFound records that the newest release tag, release, was searched for the task's change and does not hold it. A task that has a shipped release is never marked.
func (s *Store) SetNotFound(ctx context.Context, project string, taskID int64, release string) error {
	if !releaseRE.MatchString(release) {
		return fmt.Errorf("not a release tag")
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO task_release_lost (board_id, task_id, release, found_at)
		SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM task_shipped WHERE board_id = ? AND task_id = ?)
		ON CONFLICT(board_id, task_id) DO UPDATE SET release = excluded.release, found_at = excluded.found_at`, project, taskID, release, nowUTC(), project, taskID)
	return err
}

// ClearNotFound drops the mark (a task sent back is no longer waiting for a release).
func (s *Store) ClearNotFound(ctx context.Context, project string, taskID int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM task_release_lost WHERE board_id = ? AND task_id = ?`, project, taskID)
	return err
}

// NotFoundTasks is the board's tasks marked not found in a release, by task id, with the newest tag searched.
func (s *Store) NotFoundTasks(ctx context.Context, project string) (map[int64]string, error) {
	rows, err := s.reader().QueryxContext(ctx, `SELECT task_id, release FROM task_release_lost WHERE board_id = ?`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var id int64
		var rel string
		if err := rows.Scan(&id, &rel); err != nil {
			return nil, err
		}
		out[id] = rel
	}
	return out, rows.Err()
}

// ShippedTasks is the set of task ids of the board that have a recorded release.
func (s *Store) ShippedTasks(ctx context.Context, project string) (map[int64]string, error) {
	rows, err := s.reader().QueryxContext(ctx, `SELECT task_id, release FROM task_shipped WHERE board_id = ?`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var id int64
		var rel string
		if err := rows.Scan(&id, &rel); err != nil {
			return nil, err
		}
		out[id] = rel
	}
	return out, rows.Err()
}

// FillTargetReleases sets TargetRelease and ShippedIn on every task from two reads (a list of any size is two queries).
func (s *Store) FillTargetReleases(ctx context.Context, tasks []Task) error {
	if len(tasks) == 0 {
		return nil
	}
	boards := map[string]bool{}
	for i := range tasks {
		boards[tasks[i].BoardID] = true
	}
	type key struct {
		board string
		id    int64
	}
	plan, ship, lost := map[key]string{}, map[key]string{}, map[key]bool{}
	for b := range boards {
		rows, err := s.reader().QueryxContext(ctx, `SELECT task_id, release FROM task_target_release WHERE board_id = ?`, b)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id int64
			var rel string
			if err := rows.Scan(&id, &rel); err != nil {
				rows.Close()
				return err
			}
			plan[key{b, id}] = rel
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
		shipped, err := s.ShippedTasks(ctx, b)
		if err != nil {
			return err
		}
		for id, rel := range shipped {
			ship[key{b, id}] = rel
		}
		notFound, err := s.NotFoundTasks(ctx, b)
		if err != nil {
			return err
		}
		for id := range notFound {
			lost[key{b, id}] = true
		}
	}
	for i := range tasks {
		k := key{tasks[i].BoardID, tasks[i].ID}
		tasks[i].TargetRelease, tasks[i].ShippedIn = plan[k], ship[k]
		tasks[i].ReleaseState = ""
		if lost[k] && ship[k] == "" {
			tasks[i].ReleaseState = ReleaseNotFound
		}
	}
	return nil
}

// TaskIDsForRelease is the tasks of a board planned for, or shipped in, the release (the task list's --release filter).
func (s *Store) TaskIDsForRelease(ctx context.Context, project, release string) ([]int64, error) {
	rows, err := s.reader().QueryxContext(ctx, `SELECT task_id FROM task_target_release WHERE board_id = ? AND release = ? UNION SELECT task_id FROM task_shipped WHERE board_id = ? AND release = ? ORDER BY 1`, project, release, project, release)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// ShippedOf is the release a task shipped in ("" when git has not said).
func (s *Store) ShippedOf(ctx context.Context, project string, taskID int64) (release string) {
	_ = s.reader().QueryRowxContext(ctx, `SELECT release FROM task_shipped WHERE board_id = ? AND task_id = ?`, project, taskID).Scan(&release)
	return release
}

// TaskPlan is one task's planned release and who set it.
type TaskPlan struct {
	Release string
	By      string
}

// TargetReleasesOf is every plan of a board's tasks, by task id.
func (s *Store) TargetReleasesOf(ctx context.Context, project string) (map[int64]TaskPlan, error) {
	rows, err := s.reader().QueryxContext(ctx, `SELECT task_id, release, set_by FROM task_target_release WHERE board_id = ?`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]TaskPlan{}
	for rows.Next() {
		var id int64
		var p TaskPlan
		if err := rows.Scan(&id, &p.Release, &p.By); err != nil {
			return nil, err
		}
		out[id] = p
	}
	return out, rows.Err()
}
