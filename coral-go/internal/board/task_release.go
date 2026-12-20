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
		// a goal's planned release (goal release): its tasks inherit it unless they carry their own. Additive: a goal with no row has none.
		`CREATE TABLE IF NOT EXISTS goal_target_release (board_id TEXT NOT NULL, goal_id INTEGER NOT NULL, release TEXT NOT NULL, set_by TEXT NOT NULL DEFAULT '', set_at TEXT NOT NULL, PRIMARY KEY (board_id, goal_id))`,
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

// NoneRelease is the stored mark of a task that says "no release" itself: it overrides its goal's release. A task with no row inherits its goal's.
const NoneRelease = "none"

// InheritRelease is the word that clears a task's own value, so it follows its goal's release again.
const InheritRelease = "inherit"

// ClearTargetRelease takes a task's own release value away: it follows its goal's release again.
func (s *Store) ClearTargetRelease(ctx context.Context, project string, taskID int64) error {
	if err := s.requireTaskOnBoard(ctx, project, taskID); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM task_target_release WHERE board_id = ? AND task_id = ?`, project, taskID)
	return err
}

func (s *Store) requireTaskOnBoard(ctx context.Context, project string, taskID int64) error {
	var n int
	if err := s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, project); err != nil {
		return err
	}
	if n == 0 {
		return fmt.Errorf("task not found")
	}
	return nil
}

// SetTargetRelease plans a task for a release ("" says the task has no release, overriding its goal's: use ClearTargetRelease to follow the goal). The task must be on the board.
func (s *Store) SetTargetRelease(ctx context.Context, project string, taskID int64, release, who string) error {
	var n int
	if err := s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, project); err != nil {
		return err
	}
	if n == 0 {
		return fmt.Errorf("task not found")
	}
	if release == "" {
		release = NoneRelease
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO task_target_release (board_id, task_id, release, set_by, set_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(board_id, task_id) DO UPDATE SET release = excluded.release, set_by = excluded.set_by, set_at = excluded.set_at`, project, taskID, release, who, nowUTC())
	return err
}

// TargetReleaseOf is a task's effective plan and who set it ("" when none): its own value, else its goal's.
func (s *Store) TargetReleaseOf(ctx context.Context, project string, taskID int64) (release, by string) {
	p := s.TaskPlanOf(ctx, project, taskID)
	return p.Release, p.By
}

// Where an effective plan comes from.
const (
	ReleaseOwn  = "own"  // the task's own value (a release, or none)
	ReleaseGoal = "goal" // inherited from the task's goal
)

// TaskPlanOf is a task's effective plan: its own value if it has one ("none" is one: no release), else its goal's. From says which; GoalID is the goal an inherited plan came from.
func (s *Store) TaskPlanOf(ctx context.Context, project string, taskID int64) TaskPlan {
	var own struct {
		Release string `db:"release"`
		By      string `db:"set_by"`
	}
	if err := s.reader().GetContext(ctx, &own, `SELECT release, set_by FROM task_target_release WHERE board_id = ? AND task_id = ?`, project, taskID); err == nil {
		if own.Release == NoneRelease {
			own.Release = ""
		}
		return TaskPlan{Release: own.Release, By: own.By, From: ReleaseOwn}
	}
	var g struct {
		Goal    int64  `db:"goal_id"`
		Release string `db:"release"`
		By      string `db:"set_by"`
	}
	if err := s.reader().GetContext(ctx, &g, `SELECT g.goal_id, g.release, g.set_by FROM board_tasks t JOIN goal_target_release g ON g.board_id = t.board_id AND g.goal_id = t.goal_id WHERE t.board_id = ? AND t.id = ?`, project, taskID); err == nil {
		return TaskPlan{Release: g.Release, By: g.By, From: ReleaseGoal, GoalID: g.Goal}
	}
	return TaskPlan{}
}

// GoalTargetRelease is a goal's planned release ("" when none).
func (s *Store) GoalTargetRelease(ctx context.Context, board string, goalID int64) string {
	var rel string
	_ = s.reader().GetContext(ctx, &rel, `SELECT release FROM goal_target_release WHERE board_id = ? AND goal_id = ?`, board, goalID)
	return rel
}

// SetGoalTargetRelease plans a goal for a release ("" clears it). Its tasks with no value of their own follow it, at once and on any later change; tasks with their own value keep it.
func (s *Store) SetGoalTargetRelease(ctx context.Context, board string, goalID int64, release, who string) error {
	var n int
	if err := s.db.GetContext(ctx, &n, `SELECT COUNT(*) FROM board_goals WHERE id = ? AND board_id = ?`, goalID, board); err != nil {
		return err
	}
	if n == 0 {
		return ErrGoalNotFound
	}
	if release == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM goal_target_release WHERE board_id = ? AND goal_id = ?`, board, goalID)
		return err
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO goal_target_release (board_id, goal_id, release, set_by, set_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(board_id, goal_id) DO UPDATE SET release = excluded.release, set_by = excluded.set_by, set_at = excluded.set_at`, board, goalID, release, who, nowUTC())
	return err
}

// GoalReleaseCounts is how many of a goal's tasks follow its release and how many carry their own value.
func (s *Store) GoalReleaseCounts(ctx context.Context, board string, goalID int64) (inherit, override int) {
	_ = s.reader().GetContext(ctx, &override, `SELECT COUNT(*) FROM board_tasks t WHERE t.board_id = ? AND t.goal_id = ? AND EXISTS (SELECT 1 FROM task_target_release o WHERE o.board_id = t.board_id AND o.task_id = t.id)`, board, goalID)
	_ = s.reader().GetContext(ctx, &inherit, `SELECT COUNT(*) FROM board_tasks t WHERE t.board_id = ? AND t.goal_id = ? AND NOT EXISTS (SELECT 1 FROM task_target_release o WHERE o.board_id = t.board_id AND o.task_id = t.id)`, board, goalID)
	return inherit, override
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
	from := map[key]string{}
	goalRel := map[key]string{} // a goal's release, by board and goal id
	for b := range boards {
		grows, err := s.reader().QueryxContext(ctx, `SELECT goal_id, release FROM goal_target_release WHERE board_id = ?`, b)
		if err != nil {
			return err
		}
		for grows.Next() {
			var id int64
			var rel string
			if err := grows.Scan(&id, &rel); err != nil {
				grows.Close()
				return err
			}
			goalRel[key{b, id}] = rel
		}
		grows.Close()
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
			if rel == NoneRelease {
				rel = ""
			}
			plan[key{b, id}] = rel
			from[key{b, id}] = ReleaseOwn
		}
		rows.Close()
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
		tasks[i].TargetReleaseFrom = from[k]
		if from[k] == "" && tasks[i].GoalID != nil { // no value of its own: the goal's
			if rel := goalRel[key{tasks[i].BoardID, *tasks[i].GoalID}]; rel != "" {
				tasks[i].TargetRelease, tasks[i].TargetReleaseFrom = rel, ReleaseGoal
			}
		}
		if tasks[i].TargetRelease == "" && from[k] != ReleaseOwn {
			tasks[i].TargetReleaseFrom = ""
		}
		tasks[i].ReleaseState = ""
		if lost[k] && ship[k] == "" {
			tasks[i].ReleaseState = ReleaseNotFound
		}
	}
	return nil
}

// TaskIDsForRelease is the tasks of a board planned for, or shipped in, the release (the task list's --release filter).
func (s *Store) TaskIDsForRelease(ctx context.Context, project, release string) ([]int64, error) {
	rows, err := s.reader().QueryxContext(ctx, `SELECT task_id FROM task_target_release WHERE board_id = ? AND release = ? UNION SELECT task_id FROM task_shipped WHERE board_id = ? AND release = ? UNION `+inheritingReleaseSQL+` ORDER BY 1`, project, release, project, release, project, release)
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
	From    string // ReleaseOwn or ReleaseGoal; "" when the task has no plan
	GoalID  int64  // the goal an inherited plan came from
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
		p := TaskPlan{From: ReleaseOwn}
		if err := rows.Scan(&id, &p.Release, &p.By); err != nil {
			return nil, err
		}
		if p.Release == NoneRelease {
			p.Release = ""
		}
		out[id] = p
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// the tasks with no value of their own follow their goal's
	inh, err := s.reader().QueryxContext(ctx, `SELECT t.id, t.goal_id, g.release, g.set_by FROM board_tasks t JOIN goal_target_release g ON g.board_id = t.board_id AND g.goal_id = t.goal_id
		WHERE t.board_id = ? AND NOT EXISTS (SELECT 1 FROM task_target_release o WHERE o.board_id = t.board_id AND o.task_id = t.id)`, project)
	if err != nil {
		return nil, err
	}
	defer inh.Close()
	for inh.Next() {
		var id int64
		p := TaskPlan{From: ReleaseGoal}
		if err := inh.Scan(&id, &p.GoalID, &p.Release, &p.By); err != nil {
			return nil, err
		}
		out[id] = p
	}
	return out, inh.Err()
}

// inheritingReleaseSQL selects the tasks of a board (? board, ? release) that follow their goal's release: no value of their own, and a goal planned for it.
const inheritingReleaseSQL = `SELECT t.id FROM board_tasks t JOIN goal_target_release g ON g.board_id = t.board_id AND g.goal_id = t.goal_id
	WHERE t.board_id = ? AND g.release = ? AND NOT EXISTS (SELECT 1 FROM task_target_release o WHERE o.board_id = t.board_id AND o.task_id = t.id)`
