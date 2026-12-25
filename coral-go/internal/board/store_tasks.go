// Creating, listing, claiming, completing and updating tasks (moved out of store.go, #4998; no behaviour change).

package board

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/ptr"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/naming"
)

// GetTask returns one task on a board.
func (s *Store) GetTask(ctx context.Context, project string, taskID int64) (*Task, error) {
	t, err := s.getTaskByID(ctx, project, taskID)
	if err != nil {
		return nil, err
	}
	if t.FollowUps, err = s.FollowUps(ctx, project, taskID); err != nil {
		return nil, err
	}
	if t.Images, err = s.FieldImages(ctx, project, FieldImagesTask, TaskFieldImagesOwner(taskID)); err != nil {
		return nil, err
	}
	return t, nil
}

// getTaskByID fetches a task by ID and board_id.
func (s *Store) getTaskByID(ctx context.Context, project string, taskID int64) (*Task, error) {
	// The pool is read in the same statement as the row: a hand-out sets the assignee and (by a trigger) takes the pool off, and two reads around it came back as a task with no assignee and no pool (#29202).
	var row struct {
		Task
		PoolRowID   sql.NullInt64  `db:"pool_row_id"`
		PoolRowName sql.NullString `db:"pool_row_name"`
	}
	err := s.reader().GetContext(ctx, &row,
		"SELECT id, revision, (SELECT COALESCE(MAX(version),1) FROM task_versions WHERE task_id=board_tasks.id) AS version, "+taskColumnsAfterRevision+", "+
			"(SELECT p.id FROM board_task_pools tp JOIN board_pools p ON p.id = tp.pool_id WHERE tp.task_id = board_tasks.id) AS pool_row_id, "+
			"(SELECT p.name FROM board_task_pools tp JOIN board_pools p ON p.id = tp.pool_id WHERE tp.task_id = board_tasks.id) AS pool_row_name "+
			"FROM board_tasks WHERE id = ? AND board_id = ?", taskID, project)
	if err != nil {
		return nil, err
	}
	t := row.Task
	if err := s.hydrateWorkflow(ctx, &t); err != nil {
		return nil, err
	}
	setTaskPool(&t, row.PoolRowID, row.PoolRowName)
	t.TargetRelease, _ = s.TargetReleaseOf(ctx, project, taskID)
	t.ShippedIn = s.ShippedOf(ctx, project, taskID)
	if t.ShippedIn == "" {
		if lost, err := s.NotFoundTasks(ctx, project); err == nil && lost[taskID] != "" {
			t.ReleaseState = ReleaseNotFound
		}
	}
	if t.GoalID != nil {
		if ws, err := s.TaskRuleWarnings(ctx, project, taskID); err == nil {
			t.RuleWarnings = ws
		}
		if wv, err := s.TaskRuleWaivers(ctx, project, taskID); err == nil {
			t.RuleWaivers = wv
		}
		if w, err := loadWorkflow(ctx, s.reader(), taskID); err == nil {
			t.Rules = s.TaskRules(ctx, project, taskID, w, *t.GoalID)
		}
	}
	// Keep the text and its approval token consistent if an edit committed while
	// the workflow was being hydrated. Workflow-only lifecycle updates remain live.
	var latestVersion int
	if err := s.reader().GetContext(ctx, &latestVersion, "SELECT COALESCE(MAX(version),1) FROM task_versions WHERE task_id=?", taskID); err != nil {
		return nil, err
	}
	if latestVersion != t.Version {
		var snapshot string
		if err := s.reader().GetContext(ctx, &snapshot, "SELECT snapshot_json FROM task_versions WHERE task_id=? AND version=?", taskID, t.Version); err != nil {
			return nil, err
		}
		var text TaskText
		if err := json.Unmarshal([]byte(snapshot), &text); err != nil {
			return nil, err
		}
		t.Workflow.EffectiveInstructions = text.Instructions
	}
	t.BlockedBy, err = s.GetTaskDependencies(ctx, t.ID)
	if err != nil {
		return nil, err
	}
	return &t, nil
}

// CreateTaskOpts holds optional parameters for CreateTask.
type CreateTaskOpts struct {
	BlockedBy []TaskDep
	MaxDepth  int
	Draft     bool
	Workflow  TaskWorkflow
	// PoolID gives the new task to a pool of its board instead of an assignee (goal #474); with an assignee it is refused.
	PoolID *int64
	// GoalID links the new task to a goal of its board (#7087); a goal of another board or a closed one refuses the task. A retry of a task that has a goal, with none given, continues under it.
	GoalID *int64
	// reviewTask is set only by Coral's own review flow (review_flow.go) for a review task it makes: such a task is exempt from a board's require-a-goal rule (#7116). It is unexported on purpose: no
	// caller outside this package, and nothing a request carries (the workflow's review_of is a field the caller sets), can claim the exemption.
	reviewTask bool
	// remote links the new task to a goal of another team, for the request it was made for (#7361): set only by AcceptGoalRequest, so nothing a request carries sets it.
	remote *remoteGoalLink
}

// checkPriority is the answer for a priority that is not one of the four the board keeps (the table's CHECK is the backstop; its text is not an answer a caller should read).
func checkPriority(priority string) error {
	switch priority {
	case "critical", "high", "medium", "low":
		return nil
	}
	shown := priority
	if r := []rune(shown); len(r) > 40 {
		shown = string(r[:40]) + "…" // the caller's text is echoed quoted and cut: control characters and a very long value do not come back raw
	}
	return fmt.Errorf("invalid priority: %q (use critical, high, medium or low)", shown)
}

// CreateTask inserts a task and returns it.
func (s *Store) CreateTask(ctx context.Context, project, title, body, priority, createdBy string, assignedTo ...string) (*Task, error) {
	return s.CreateTaskWithOpts(ctx, project, title, body, priority, createdBy, nil, assignedTo...)
}

// CreateTaskWithOpts inserts a task with optional dependency configuration.
func (s *Store) CreateTaskWithOpts(ctx context.Context, project, title, body, priority, createdBy string, opts *CreateTaskOpts, assignedTo ...string) (*Task, error) {
	createdBy = storedActor(ctx, createdBy) // a server collaborator's task is theirs (task #29403)
	if priority == "" {
		priority = "medium"
	}
	if err := checkPriority(priority); err != nil {
		return nil, err
	}
	w := TaskWorkflow{}
	if opts != nil {
		w = opts.Workflow
	}
	w, err := s.prepareWorkflow(ctx, project, w)
	if err != nil {
		return nil, err
	}
	now := nowUTC()

	var bodyPtr *string
	if body != "" {
		bodyPtr = &body
	}
	var assignPtr *string
	if len(assignedTo) > 0 && assignedTo[0] != "" {
		assignPtr = &assignedTo[0]
	}
	if opts != nil && opts.PoolID != nil {
		if assignPtr != nil {
			return nil, ErrPoolAndAssignee
		}
		if _, err := s.GetPool(ctx, project, *opts.PoolID); err != nil {
			return nil, err
		}
	}

	initialStatus := "draft"

	goalID, err := s.goalForNewTask(ctx, project, opts, w)
	if err != nil {
		return nil, err
	}
	remoteBoard, remoteGoal, requestID, requestServer, requestBoard, err := remoteColumns(opts, goalID)
	if err != nil {
		return nil, err
	}
	createWarn, err := s.checkNeedsAtCreate(ctx, goalID, project, body, opts)
	if err != nil {
		return nil, err
	}
	result, err := s.execEnsuringBoard(ctx, project,
		`INSERT INTO board_tasks (board_id, title, body, status, priority, created_by, assigned_to, created_at, goal_id, remote_board_uid, remote_goal_uid, request_id, request_server, request_board, initial_instructions)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		project, title, bodyPtr, initialStatus, priority, createdBy, assignPtr, now, goalID, remoteBoard, remoteGoal, requestID, requestServer, requestBoard, w.Instructions)
	if err != nil {
		return nil, err
	}
	taskID, _ := result.LastInsertId()
	if opts != nil && opts.PoolID != nil {
		if err := s.SetTaskPool(ctx, project, taskID, opts.PoolID); err != nil {
			_, _ = s.db.ExecContext(ctx, `DELETE FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, project)
			return nil, err
		}
	}
	_ = s.NoteActor(ctx, project, ActorTaskCreate, strconv.FormatInt(taskID, 10), "", createdBy)                   // who made it, for the Inbox row (task #25367)
	if err := noteStep(ctx, s.db, project, taskID, StepCreated, createdBy, ptr.Value(assignPtr), ""); err != nil { // who made it, and for whom (#25366)
		return nil, err
	}
	// Keep new tasks unclaimable until configuration and dependencies are stored.
	// #13566: not a writer of what the team's artifact list reads (lst_art_refs: the task's artifacts and the completion review's submitter, time and artifacts, and the columns of a task that has artifacts): a new task has no artifacts: the list only walks tasks that have some
	if err := saveWorkflow(ctx, s.db, taskID, w); err != nil {
		return nil, err
	}

	if err := s.addNewTaskDependencies(ctx, project, taskID, opts); err != nil {
		return nil, err
	}
	// Dependency/workflow refusals above must never reopen a goal.
	reopened := false
	if goalID != nil {
		reopened, err = reopenTaskGoal(ctx, s.db, project, *goalID)
		if err != nil {
			return nil, err
		}
	}
	var task *Task
	if opts != nil && opts.Draft {
		task, err = s.getTaskByID(ctx, project, taskID)
	} else {
		task, err = s.publishNewTask(ctx, project, taskID, w)
	}
	if task != nil {
		task.GoalReopened = reopened
	}
	if err == nil && goalID != nil {
		s.recordCreateWarnings(ctx, project, taskID, *goalID, createWarn)
	}
	return task, err
}

// addNewTaskDependencies stores the new task's blockers (a chain of three at most unless the caller allows more); a refused one takes the task and its workflow back out, so a refusal leaves no task behind.
func (s *Store) addNewTaskDependencies(ctx context.Context, project string, taskID int64, opts *CreateTaskOpts) error {
	if opts == nil || len(opts.BlockedBy) == 0 {
		return nil
	}
	maxDepth := opts.MaxDepth
	if maxDepth <= 0 {
		maxDepth = 3
	}
	if err := s.AddTaskDependencies(ctx, project, taskID, opts.BlockedBy, maxDepth); err != nil {
		s.db.ExecContext(ctx, "DELETE FROM task_workflows WHERE task_id = ?", taskID)
		s.db.ExecContext(ctx, "DELETE FROM board_tasks WHERE id = ? AND board_id = ?", taskID, project)
		return err
	}
	return nil
}

// publishNewTask makes a stored task claimable; a retry also takes over the dependents of the task it retries.
func (s *Store) publishNewTask(ctx context.Context, project string, taskID int64, w TaskWorkflow) (*Task, error) {
	task, err := s.PublishTask(ctx, project, taskID)
	if err != nil {
		return nil, err
	}
	if w.RetryOf == 0 {
		return task, nil
	}
	if err := s.RewireRetryDependents(ctx); err != nil {
		return nil, err
	}
	return s.getTaskByID(ctx, project, taskID)
}

// goalForNewTask is the goal a new task is linked to: the one asked for, else the retried task's own; it refuses a goal that is not the board's and a task with none on a board that requires one. It stores nothing: a refusal leaves no task behind.
func (s *Store) goalForNewTask(ctx context.Context, project string, opts *CreateTaskOpts, w TaskWorkflow) (*int64, error) {
	var goalID *int64
	if opts != nil && opts.GoalID != nil {
		if err := s.checkGoalForTask(ctx, s.db, project, *opts.GoalID); err != nil {
			return nil, err
		}
		goalID = opts.GoalID
	} else if w.RetryOf != 0 {
		goalID = s.inheritedGoal(ctx, project, w.RetryOf)
	}
	// A review task Coral makes serves the goal of the task it reviews (#16183), so Goals and the Operator's rule see it where the work is: the task's own goal while that goal is open.
	// Only a reviewed task with no goal, or a closed one, leaves it with none (and exempt, below).
	if goalID == nil && opts != nil && opts.reviewTask && w.ReviewOf != 0 {
		goalID = s.inheritedGoal(ctx, project, w.ReviewOf)
	}
	// A board that requires a goal refuses a task with none, before anything is stored (#7116). A review task Coral makes for a task in review is not the person's to give a goal: it is exempt, or
	// a board that requires goals could not review its own work.
	if goalID == nil && (opts == nil || (!opts.reviewTask && opts.remote == nil)) { // a task made for another team's request has that team's goal
		if on, err := s.requiresGoal(ctx, s.db, project); err != nil {
			return nil, err
		} else if on {
			// A team an ask started puts a task made with no goal on the ask's goal while that goal is open (#24815); any other board refuses it.
			if g := s.askGoal(ctx, project); g != nil {
				return g, nil
			}
			return nil, ErrGoalRequired
		}
	}
	return goalID, nil
}

// remoteColumns are the columns of a task made for another team's request (all nil for any other task). A task has a local goal or a remote one, never both.
func remoteColumns(opts *CreateTaskOpts, goalID *int64) (remoteBoard, remoteGoal, requestID, requestServer, requestBoard *string, err error) {
	if opts == nil || opts.remote == nil {
		return
	}
	if goalID != nil {
		return nil, nil, nil, nil, nil, ErrGoalRequestAnswered
	}
	r := opts.remote
	remoteGoal, requestID, requestServer, requestBoard = &r.GoalUID, &r.RequestID, &r.Server, &r.Board
	if r.BoardUID != "" {
		remoteBoard = &r.BoardUID
	}
	return
}

// ListTasks returns all tasks for a project, ordered by priority then ID.
func (s *Store) ListTasks(ctx context.Context, project string) ([]Task, error) {
	tasks, _, err := s.ListTasksCapped(ctx, project, 0)
	return tasks, err
}

// ListTasksCapped is ListTasks limited to max rows (max <= 0: every row). more says there were rows past the cap, so a caller
// that must bound a reply (the full=1 list a viewer or an agent can ask for, #4602) can say it was cut.
func (s *Store) ListTasksCapped(ctx context.Context, project string, max int) (tasks []Task, more bool, err error) {
	if _, err = s.ReleaseLapsedParks(ctx, project); err != nil { // a park whose end passed: one task in progress per owner before the list says so (#11659)
		return nil, false, err
	}
	q := `SELECT ` + taskColumns + ` FROM board_tasks WHERE board_id = ?
		 ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 END, id ASC`
	args := []any{project}
	if max > 0 {
		q += " LIMIT ?"
		args = append(args, max+1)
	}
	if err = s.reader().SelectContext(ctx, &tasks, q, args...); err != nil {
		return nil, false, err
	}
	if max > 0 && len(tasks) > max {
		// More than the cap: keep what a reader of the whole list needs first, every open task and then the newest done ones
		// (the coordination report reads full=1 for the board's state: the first 500 by priority and id were the OLDEST
		// critical tasks, done long ago, and dropped the newest and the low-priority open ones, #4622). The kept rows come out
		// in the same order as before.
		more = true
		tasks = tasks[:0]
		q = `SELECT ` + taskColumns + ` FROM board_tasks WHERE board_id = ?
		 ORDER BY CASE WHEN ` + doneTaskStatusSQL + ` THEN 1 ELSE 0 END ASC,
		          CASE WHEN ` + doneTaskStatusSQL + ` THEN 0 ELSE CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 END END ASC,
		          CASE WHEN ` + doneTaskStatusSQL + ` THEN -id ELSE id END ASC LIMIT ?`
		if err = s.reader().SelectContext(ctx, &tasks, q, project, max); err != nil {
			return nil, false, err
		}
		sort.SliceStable(tasks, func(i, j int) bool {
			ri, rj := taskPriorityRank(tasks[i].Priority), taskPriorityRank(tasks[j].Priority)
			if ri != rj {
				return ri < rj
			}
			return tasks[i].ID < tasks[j].ID
		})
	}
	s.populateTaskDeps(ctx, tasks)
	return tasks, more, nil
}

// taskPriorityRank is the order ListTasks sorts priorities in (critical first); an unknown value sorts first, as SQLite
// sorts a NULL.
func taskPriorityRank(priority string) int {
	switch priority {
	case "critical":
		return 0
	case "high":
		return 1
	case "medium":
		return 2
	case "low":
		return 3
	}
	return -1
}

// CountOpenTasksCreatedBy is how many open tasks (pending, in progress, blocked, draft, review pending) createdBy has created on a board.
func (s *Store) CountOpenTasksCreatedBy(ctx context.Context, project, createdBy string) (int, error) {
	var n int
	err := s.reader().GetContext(ctx, &n, `SELECT COUNT(*) FROM board_tasks WHERE board_id = ? AND created_by = ? AND `+openTaskStatusSQL, project, createdBy)
	return n, err
}

// ListOpenTasks returns the board's pending, in-progress, blocked and draft
// tasks with their BlockedBy dependencies, but without workflow hydration
// (Task.Workflow is left zero). It is the cheap read for frequently polled views
// such as the team status endpoint: ListTasks hydrates every task, completed
// ones included, with several queries each, which on a long-lived board means
// thousands of queries holding the single connection per call.
func (s *Store) ListOpenTasks(ctx context.Context, project string) ([]Task, error) {
	var tasks []Task
	err := s.reader().SelectContext(ctx, &tasks,
		`SELECT `+taskColumnsNoHeld+` FROM board_tasks
		 WHERE board_id = ? AND status IN ('pending', 'in_progress', 'blocked', 'draft')
		 ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 END, id ASC`,
		project)
	if err != nil {
		return nil, err
	}
	s.loadBlockedBy(ctx, tasks)
	return tasks, nil
}

// ListOpenTaskStates is ListOpenTasks for a caller that reads a task's state and not its text: id, title, status, priority, assignee, the times, parking and goal, and BlockedBy; no body, completion
// message, session or cost columns (they are empty). The board status read (polled by every open sidebar), the health monitor and the claim nudges read the whole open set of a board on a timer, and
// the wide rows were megabytes of text they never read (#9114).
func (s *Store) ListOpenTaskStates(ctx context.Context, project string) ([]Task, error) {
	rows, err := s.reader().QueryContext(ctx,
		`SELECT id, revision, board_id, title, status, priority, created_by, assigned_to, created_at, claimed_at, parked_reason, parked_until, remind_at, not_before, goal_id, `+updatedAtSQL+` AS updated_at FROM board_tasks
		 WHERE board_id = ? AND status IN ('pending', 'in_progress', 'blocked', 'draft') AND NOT `+heldSQL+` ORDER BY id`,
		project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	// Scanned by hand into the fields this read has: sqlx's reflection per row and column was a third of the read's time on a board of 1,600 open tasks (#9745).
	var tasks []Task
	for rows.Next() {
		var t Task
		if err := rows.Scan(&t.ID, &t.Revision, &t.BoardID, &t.Title, &t.Status, &t.Priority, &t.CreatedBy, &t.AssignedTo, &t.CreatedAt, &t.ClaimedAt, &t.ParkedReason, &t.ParkedUntil, &t.RemindAt, &t.NotBefore, &t.GoalID, &t.UpdatedAt); err != nil {
			return nil, err
		}
		tasks = append(tasks, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// The order is made here, not by an ORDER BY: the database sorted the rows through a temporary b-tree (about a third of the read's time on a board of 1,600 open tasks, #9745), and the rows come
	// out of the (board, status) index in an order the sort here replaces: critical, high, medium, low (a priority that is none of them first, as NULL sorts), then oldest first.
	tasks = sortOpenStates(tasks)
	s.loadOpenBlockedBy(ctx, tasks, project)
	return tasks, nil
}

// openStatesPriority is a priority's place in the open task states' order: critical, high, medium, low; anything else (the CASE of the old ORDER BY gave it NULL, which sorts first) before them.
func openStatesPriority(p string) int {
	switch p {
	case "critical":
		return 0
	case "high":
		return 1
	case "medium":
		return 2
	case "low":
		return 3
	}
	return -1
}

// reviewParentsSQL is the tasks in a review with their workflows: tasksUnderReviewSQL's rows plus the workflow, whose rounds name the review tasks.
const reviewParentsSQL = `SELECT t.id, t.status, t.assigned_to, t.created_at, w.data FROM board_tasks t JOIN task_workflows w ON w.task_id = t.id
	 WHERE t.board_id = ? AND t.status IN ('review_pending', 'in_progress') AND (t.status = 'review_pending' OR CASE WHEN json_valid(w.data) THEN json_extract(w.data, '$.completion_review') END IS NOT NULL)`

// ListReviewStates returns what the health report's open-review lines read (#9779), with each task's Workflow and nothing else of it but id, status, assignee and creation time: the tasks waiting
// in review_pending or submitted for their review, and the review tasks still pending or in progress that those tasks' rounds name. ListOpenTaskStates carries no workflows and has no review_pending,
// and finding the review tasks by their workflows' review_of cost one lookup per open task on every poll (0.9 ms of a board with 1,600 open tasks); the rounds of the few tasks in review name
// them directly, as DelegateReview and the review pool record every review task they make in a round.
// A review task left open for a task that is no longer in review (one of two reviewers rejected, the task is back with its author) is stale and not listed.
func (s *Store) ListReviewStates(ctx context.Context, project string) ([]Task, error) {
	var rows []struct {
		ID         int64   `db:"id"`
		Status     string  `db:"status"`
		AssignedTo *string `db:"assigned_to"`
		CreatedAt  string  `db:"created_at"`
		Data       string  `db:"data"`
	}
	if err := s.reader().SelectContext(ctx, &rows, reviewParentsSQL, project); err != nil {
		return nil, err
	}
	tasks := make([]Task, 0, len(rows))
	var reviewIDs []int64
	seen := map[int64]bool{}
	for _, r := range rows {
		w, _ := decodeWorkflow(r.Data, true) // an unreadable workflow is a zero one, as hydrateWorkflows leaves it
		tasks = append(tasks, Task{ID: r.ID, Status: r.Status, AssignedTo: r.AssignedTo, CreatedAt: r.CreatedAt, Workflow: w})
		for _, round := range w.ReviewRounds {
			for _, rv := range round.Reviewers {
				if rv.ReviewTaskID > 0 && !seen[rv.ReviewTaskID] {
					seen[rv.ReviewTaskID] = true
					reviewIDs = append(reviewIDs, rv.ReviewTaskID)
				}
			}
		}
	}
	err := forEachIDChunk(reviewIDs, func(ph string, args []any) error {
		var reviews []struct {
			ID         int64   `db:"id"`
			Status     string  `db:"status"`
			AssignedTo *string `db:"assigned_to"`
			CreatedAt  string  `db:"created_at"`
			Data       string  `db:"data"`
		}
		if err := s.reader().SelectContext(ctx, &reviews, `SELECT t.id, t.status, t.assigned_to, t.created_at, COALESCE(w.data, '') AS data FROM board_tasks t LEFT JOIN task_workflows w ON w.task_id = t.id
			 WHERE t.board_id = ? AND t.status IN ('pending', 'in_progress') AND t.id IN (`+ph+`)`, append([]any{project}, args...)...); err != nil {
			return err
		}
		for _, r := range reviews {
			w, _ := decodeWorkflow(r.Data, r.Data != "")
			if w.ReviewOf > 0 {
				tasks = append(tasks, Task{ID: r.ID, Status: r.Status, AssignedTo: r.AssignedTo, CreatedAt: r.CreatedAt, Workflow: w})
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return tasks, nil
}

// The status test is two parts on purpose: IN (...) gives the (board_id, status) index both its columns, so only the board's review_pending and in_progress tasks are looked at; the
// same test as one OR (status = 'review_pending' OR (status = 'in_progress' AND ...)) made SQLite walk every task of the board, completed ones included, on every poll of the board
// status (#9471: 4.6 s of the 12.5 s of CPU the status read used in a 20 s profile, for a result of nothing).
const tasksUnderReviewSQL = `SELECT t.id, COALESCE(t.assigned_to, '') AS assigned_to FROM board_tasks t
	 WHERE t.board_id = ? AND t.status IN ('review_pending', 'in_progress') AND (t.status = 'review_pending' OR EXISTS (
	   SELECT 1 FROM task_workflows w WHERE w.task_id = t.id AND CASE WHEN json_valid(w.data) THEN json_extract(w.data, '$.completion_review') END IS NOT NULL))`

// TasksUnderReview returns a board's tasks waiting for their completion review, by id,
// with their assignees: a candidate submitted for review (still in_progress, or
// review_pending once the worker's slot is released). The team status says
// "awaiting-review" only for these (#3520).
func (s *Store) TasksUnderReview(ctx context.Context, project string) (map[int64]string, error) {
	var rows []struct {
		ID         int64  `db:"id"`
		AssignedTo string `db:"assigned_to"`
	}
	err := s.reader().SelectContext(ctx, &rows,
		tasksUnderReviewSQL, project)
	if err != nil {
		return nil, err
	}
	out := make(map[int64]string, len(rows))
	for _, r := range rows {
		out[r.ID] = r.AssignedTo
	}
	return out, nil
}

// ListAllTasks returns the most recent tasks across all boards.
func (s *Store) ListAllTasks(ctx context.Context, limit int) ([]Task, error) {
	if limit <= 0 {
		limit = 100
	}
	var tasks []Task
	err := s.reader().SelectContext(ctx, &tasks,
		`SELECT `+taskColumnsNoHeld+` FROM board_tasks
		 ORDER BY created_at DESC, id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	s.populateTaskDeps(ctx, tasks)
	return tasks, nil
}

// populateTaskDeps batch-loads dependencies for a slice of tasks.
func (s *Store) populateTaskDeps(ctx context.Context, tasks []Task) {
	s.hydrateWorkflows(ctx, tasks)
	s.applyExactArtifactCounts(ctx, tasks)
	s.loadBlockedBy(ctx, tasks)
}

// loadBlockedBy batch-loads the BlockedBy dependencies for a slice of tasks.
func (s *Store) loadBlockedBy(ctx context.Context, tasks []Task) {
	if len(tasks) == 0 {
		return
	}
	ids := make([]int64, len(tasks))
	idMap := make(map[int64]*Task, len(tasks))
	for i := range tasks {
		ids[i] = tasks[i].ID
		idMap[tasks[i].ID] = &tasks[i]
	}

	// Build IN clause
	placeholders := make([]string, len(ids))
	args := make([]any, len(ids))
	for i, id := range ids {
		placeholders[i] = "?"
		args[i] = id
	}
	query := fmt.Sprintf(
		`SELECT td.task_id, td.blocked_by_task_id, td.blocked_by_board_id, bt.title, bt.status
		 FROM task_dependencies td
		 LEFT JOIN board_tasks bt ON bt.id = td.blocked_by_task_id
		 WHERE td.task_id IN (%s)`, strings.Join(placeholders, ","))

	var rows []blockedByRow
	if err := s.reader().SelectContext(ctx, &rows, query, args...); err != nil {
		return
	}
	s.attachBlockedBy(ctx, idMap, rows)
}

// blockedByRow is one dependency of a task as loadBlockedBy reads it: the upstream task's id and board, and its title and status when it is still there.
type blockedByRow struct {
	TaskID           int64   `db:"task_id"`
	BlockedByTaskID  int64   `db:"blocked_by_task_id"`
	BlockedByBoardID string  `db:"blocked_by_board_id"`
	Title            *string `db:"title"`
	Status           *string `db:"status"`
}

// attachBlockedBy puts the dependencies on their tasks, each task's in the order the rows come (by upstream id), with the rules evaluated as loadDependencyRules gives them; on a rules
// error the dependencies are listed without rule evaluation, as before.
func (s *Store) attachBlockedBy(ctx context.Context, idMap map[int64]*Task, rows []blockedByRow) {
	if len(rows) == 0 {
		return
	}
	ids := make([]int64, 0, len(idMap))
	seen := make(map[int64]bool, len(rows))
	for _, r := range rows {
		if !seen[r.TaskID] {
			seen[r.TaskID] = true
			ids = append(ids, r.TaskID)
		}
	}
	rules, rulesErr := s.loadDependencyRules(ctx, ids)
	for _, r := range rows {
		t := idMap[r.TaskID]
		if t == nil {
			continue
		}
		dep := TaskDep{TaskID: r.BlockedByTaskID, BoardID: r.BlockedByBoardID}
		if rulesErr == nil {
			applyDependencyRule(&dep, rules[dependencyRuleKey{t.ID, dep.TaskID}])
		}
		if r.Title != nil {
			dep.Title = *r.Title
		}
		if r.Status != nil {
			dep.Status = *r.Status
		}
		t.BlockedBy = append(t.BlockedBy, dep)
	}
}

// openBlockedBySQL reads the dependencies of a board's open tasks with one join, on the board and the statuses ListOpenTaskStates reads, in place of an IN list of every open task's id
// (#9475: 1,700 placeholders built, bound and parsed on every poll of the board status). The order is loadBlockedBy's: by task, then by upstream id.
const openBlockedBySQL = `SELECT td.task_id, td.blocked_by_task_id, td.blocked_by_board_id, bt.title, bt.status
	 FROM board_tasks t
	 JOIN task_dependencies td ON td.task_id = t.id
	 LEFT JOIN board_tasks bt ON bt.id = td.blocked_by_task_id
	 WHERE t.board_id = ? AND t.status IN ('pending', 'in_progress', 'blocked', 'draft')
	 ORDER BY td.task_id, td.blocked_by_task_id`

// loadOpenBlockedBy is loadBlockedBy for the tasks ListOpenTaskStates read: the whole open set of a board.
func (s *Store) loadOpenBlockedBy(ctx context.Context, tasks []Task, project string) {
	if len(tasks) == 0 {
		return
	}
	idMap := make(map[int64]*Task, len(tasks))
	for i := range tasks {
		idMap[tasks[i].ID] = &tasks[i]
	}
	var rows []blockedByRow
	if err := s.reader().SelectContext(ctx, &rows, openBlockedBySQL, project); err != nil {
		return
	}
	s.attachBlockedBy(ctx, idMap, rows)
}

// HasActiveTaskForAssignee returns true when the assignee already has another
// in-progress task on the same board. excludeTaskID can be used to ignore the
// task currently being created or reassigned.
func (s *Store) HasActiveTaskForAssignee(ctx context.Context, project, assignee string, excludeTaskID int64) (bool, error) {
	if assignee == "" {
		return false, nil
	}

	var count int
	err := s.reader().GetContext(ctx, &count,
		`SELECT COUNT(1) FROM board_tasks
		 WHERE board_id = ? AND assigned_to = ? AND `+holdsSlotSQL+` AND id != ?`, // a parked task is set aside: its assignee is not busy with it (#7819)
		project, assignee, excludeTaskID)
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

// FindIdleSubscriber returns a random active subscriber with no in-progress tasks, or nil.
// skip, when set, excludes subscribers the board cannot judge on its own (for
// example archived agents, which the session store knows about).
func (s *Store) FindIdleSubscriber(ctx context.Context, project string, skip func(*Subscriber) bool) *Subscriber {
	var subs []Subscriber
	err := s.reader().SelectContext(ctx, &subs,
		`SELECT * FROM board_subscribers
		 WHERE project = ? AND is_active = 1 AND session_name != ''
		 AND subscriber_id NOT IN (
		     SELECT assigned_to FROM board_tasks WHERE board_id = ? AND `+holdsSlotSQL+` AND assigned_to IS NOT NULL
		 )
		 ORDER BY RANDOM()`, project, project)
	if err != nil {
		return nil
	}
	for i := range subs {
		if skip == nil || !skip(&subs[i]) {
			return &subs[i]
		}
	}
	return nil
}

// ActiveTaskForSubscriber returns the subscriber's current unparked in_progress task (holdsSlotSQL), or nil.
// A parked task is set aside on purpose (#4175 step 3, #7819, #28325) and does not hold the active slot.
func (s *Store) ActiveTaskForSubscriber(ctx context.Context, project, subscriberID string) *Task {
	var task Task
	err := s.reader().GetContext(ctx, &task,
		`SELECT `+taskColumnsGoal+`
		 FROM board_tasks WHERE board_id = ? AND assigned_to = ? AND `+holdsSlotSQL+`
		 ORDER BY claimed_at DESC, id DESC LIMIT 1`, project, subscriberID)
	if err != nil {
		return nil
	}
	result, err := s.getTaskByID(ctx, project, task.ID)
	if err != nil {
		return nil
	}
	return result
}

// NextPendingTaskForSubscriber returns the next pending task assigned to or
// available for the subscriber, without claiming it. Returns nil if none.
func (s *Store) NextPendingTaskForSubscriber(ctx context.Context, project, subscriberID string) *Task {
	priorityOrder := `CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 END, id ASC`
	var task Task
	// Check assigned tasks first
	err := s.db.GetContext(ctx, &task,
		`SELECT `+taskColumnsGoal+`
		 FROM board_tasks WHERE board_id = ? AND status = 'pending' AND assigned_to = ? AND NOT `+parkedSQL+` AND NOT `+heldSQL+` AND NOT `+notYetSQL+`
		 ORDER BY `+priorityOrder+` LIMIT 1`, project, subscriberID)
	if err == nil {
		return &task
	}
	// Then unassigned: never one that waits in a named pool the subscriber is not in (#29022)
	err = s.db.GetContext(ctx, &task,
		`SELECT `+taskColumnsGoal+`
		 FROM board_tasks WHERE board_id = ? AND status = 'pending' AND (assigned_to IS NULL OR assigned_to = '') AND NOT `+parkedSQL+` AND NOT `+heldSQL+` AND NOT `+notYetSQL+` AND NOT `+poolClosedToSQL+`
		 ORDER BY `+priorityOrder+` LIMIT 1`, project, subscriberID)
	if err == nil {
		return &task
	}
	return nil
}

// holdsSlotSQL is true for a task that is its owner's one active task: in progress and not parked. A parked task is set aside on purpose (#4175 step 3), so its owner may claim another (#7819); it
// keeps its status and owner, and unparking it gives the slot back (UnparkTask).
const holdsSlotSQL = `status = 'in_progress' AND NOT ` + parkedSQL

// ClaimTask finds and atomically claims the best pending task for the subscriber.
// It first looks for tasks assigned to the subscriber, then unassigned tasks.
// Tasks are ordered by priority (critical > high > medium > low), then by ID.
// Returns nil if no tasks are available.
// An agent cannot claim a new task while they have an in-progress task. A parked task is never offered or claimed until it is unparked (#5183).
func (s *Store) ClaimTask(ctx context.Context, project, subscriberID string, requestedID ...int64) (*Task, error) {
	now := nowUTC()
	if _, err := s.ReleaseLapsedParks(ctx, project); err != nil { // a park whose end passed holds its owner's slot again: settle that before the slot is judged (#11659)
		return nil, err
	}
	if err := s.refuseWhileSlotHeld(ctx, project, subscriberID); err != nil {
		return nil, err
	}
	named := len(requestedID) > 0 && requestedID[0] > 0
	reviewsOnly := s.IsReviewsOnly(ctx, project, subscriberID)
	if reviewsOnly && named {
		// A pooled review asked for by its number (#8957): the reviewer's own review task is made and claimed for it.
		if pooled, err := s.ClaimPoolReview(ctx, project, subscriberID, requestedID[0]); err != nil || pooled != nil {
			return pooled, err
		}
	}
	candidateIDs, err := s.claimCandidates(ctx, project, subscriberID, requestedID)
	if err != nil {
		return nil, err
	}
	if reviewsOnly { // an agent that only reviews is offered review tasks, and refused a build task it names (#8957)
		if candidateIDs, err = s.reviewsOnlyCandidates(ctx, candidateIDs, named); err != nil {
			return nil, err
		}
	}
	if !reviewsOnly && !named && s.InReviewerPool(ctx, project, subscriberID) { // #17612: a bare claim by a member of the team's reviewer pool is offered review tasks only; a task named by number is still its to take
		if candidateIDs, err = s.reviewsOnlyCandidates(ctx, candidateIDs, false); err != nil {
			return nil, err
		}
	}
	for _, taskID := range candidateIDs {
		claimed, err := s.claimOne(ctx, project, subscriberID, taskID, now)
		if err != nil {
			return nil, err
		}
		if !claimed {
			continue
		}
		s.recordClaimSession(ctx, project, subscriberID, taskID)
		s.noteClaimedTaskFiles(ctx, project, taskID)
		return s.getTaskByID(ctx, project, taskID)
	}
	if reviewsOnly && !named { // nothing of its own: the oldest pooled review that matches its areas
		return s.ClaimPoolReview(ctx, project, subscriberID, 0)
	}
	return nil, nil
}

// noteClaimedTaskFiles moves the board's artifacts revision after a claim of a task that already has files (one sent back and claimed again): the claim sets its assigned_to and session_id, which the team's
// artifact list attributes its files by (#13566). A task with no files is no row of the list: no note, so a claim of one stirs nothing.
func (s *Store) noteClaimedTaskFiles(ctx context.Context, project string, taskID int64) {
	var has int
	if err := s.db.GetContext(ctx, &has, `SELECT has_artifacts FROM task_workflows WHERE task_id = ?`, taskID); err == nil && has == 1 {
		s.NoteArtifactsChanged(project)
	}
}

// errSlotHeld is the refusal of a claim by an agent that has a task in progress. SlotHeldError is the same refusal naming the open task (#21699); errors.Is(err, errSlotHeld) is true for both.
var errSlotHeld = fmt.Errorf("complete your current task before claiming a new one")

// SlotHeldError names the task that holds the claimer's one slot: a member has one task in progress, and a second claim is refused rather than moving the first (a move would hide, from its owner and the board, that work was dropped).
type SlotHeldError struct {
	TaskID int64
	Title  string
}

func (e *SlotHeldError) Error() string {
	return fmt.Sprintf("%s: #%d %q is still in progress (finish it with task complete or submit-review; to take this one first, put #%d back as still yours with task release %d --keep, then claim again; a task wait-on does not free the slot; the Orchestrator can park it)", errSlotHeld.Error(), e.TaskID, e.Title, e.TaskID, e.TaskID)
}

func (e *SlotHeldError) Is(target error) bool { return target == errSlotHeld }

// slotHeldError is the refusal naming the subscriber's open task, or the bare refusal when it cannot be read.
func (s *Store) slotHeldError(ctx context.Context, q sqlx.QueryerContext, project, subscriberID string) error {
	var held struct {
		ID    int64  `db:"id"`
		Title string `db:"title"`
	}
	if err := sqlx.GetContext(ctx, q, &held, `SELECT id, title FROM board_tasks WHERE board_id = ? AND assigned_to = ? AND `+holdsSlotSQL+` ORDER BY id LIMIT 1`, project, subscriberID); err != nil {
		return errSlotHeld
	}
	return &SlotHeldError{TaskID: held.ID, Title: clitext.Clean(held.Title)}
}

// ActiveTaskOf is the task that holds who's one slot (in progress, not parked): its number and cleaned title, or ok false when there is none.
func (s *Store) ActiveTaskOf(ctx context.Context, project, who string) (id int64, title string, ok bool) {
	var held struct {
		ID    int64  `db:"id"`
		Title string `db:"title"`
	}
	if err := s.reader().GetContext(ctx, &held, `SELECT id, title FROM board_tasks WHERE board_id = ? AND LOWER(assigned_to) = LOWER(?) AND `+holdsSlotSQL+` ORDER BY id LIMIT 1`, project, who); err != nil {
		return 0, "", false
	}
	return held.ID, clitext.Clean(held.Title), true
}

// refuseWhileSlotHeld is errSlotHeld, naming the task, when the subscriber has an active task.
func (s *Store) refuseWhileSlotHeld(ctx context.Context, project, subscriberID string) error {
	var activeCount int
	if err := s.db.GetContext(ctx, &activeCount,
		`SELECT COUNT(*) FROM board_tasks WHERE board_id = ? AND assigned_to = ? AND `+holdsSlotSQL,
		project, subscriberID); err == nil && activeCount > 0 {
		return s.slotHeldError(ctx, s.db, project, subscriberID)
	}
	return nil
}

// claimCandidates are the pending tasks a claim tries, in order: the one asked for (when it is this subscriber's or nobody's), else the subscriber's own by priority and then the unassigned pool. All of
// them are kept so a stale pending row with unmet dependencies cannot hide a later ready task.
func (s *Store) claimCandidates(ctx context.Context, project, subscriberID string, requestedID []int64) ([]int64, error) {
	priorityOrder := `CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 END, id ASC`
	if len(requestedID) > 0 && requestedID[0] > 0 {
		if t, gerr := s.GetTask(ctx, project, requestedID[0]); gerr == nil {
			if refusal := HeldRefusal(t); refusal != nil {
				return nil, refusal
			}
		}
		var candidateIDs []int64
		if err := s.db.SelectContext(ctx, &candidateIDs, `SELECT id FROM board_tasks WHERE id = ? AND board_id = ? AND status = 'pending' AND (assigned_to = ? OR assigned_to IS NULL OR assigned_to = '') AND (NOT `+parkedSQL+` OR parked_reason = '`+BacklogReason+`') AND NOT `+poolClosedToSQL, requestedID[0], project, subscriberID, subscriberID); err != nil || len(candidateIDs) == 0 {
			if t, gerr := s.GetTask(ctx, project, requestedID[0]); gerr == nil && t != nil && t.Status == "pending" && t.Pool != nil && s.poolClosedTo(ctx, t.ID, subscriberID) {
				return nil, &NotInPoolError{TaskID: t.ID, Pool: *t.Pool}
			}
			if t, gerr := s.GetTask(ctx, project, requestedID[0]); gerr == nil && t != nil && t.Status == "pending" && t.Parked(time.Now()) {
				return nil, fmt.Errorf("task #%d is parked and cannot be claimed until it is unparked", requestedID[0])
			}
			return nil, fmt.Errorf("requested task is not available to this subscriber")
		}
		return candidateIDs, nil
	}
	var assigned, unassigned []int64
	if err := s.db.SelectContext(ctx, &assigned, `SELECT id FROM board_tasks WHERE board_id = ? AND status = 'pending' AND assigned_to = ? AND NOT `+parkedSQL+` AND NOT `+heldSQL+` AND NOT `+notYetSQL+` ORDER BY `+priorityOrder, project, subscriberID); err != nil {
		return nil, err
	}
	if err := s.db.SelectContext(ctx, &unassigned, `SELECT id FROM board_tasks WHERE board_id = ? AND status = 'pending' AND (assigned_to IS NULL OR assigned_to = '') AND NOT `+parkedSQL+` AND NOT `+heldSQL+` AND NOT `+notYetSQL+` AND NOT `+poolClosedToSQL+` ORDER BY `+priorityOrder, project, subscriberID); err != nil { // a named pool's task is offered to its members only (#29022)
		return nil, err
	}
	return append(assigned, unassigned...), nil
}

// poolClosedTo: the task waits in a named pool the subscriber is not a member of.
func (s *Store) poolClosedTo(ctx context.Context, taskID int64, subscriberID string) bool {
	var n int
	err := s.db.GetContext(ctx, &n, `SELECT COUNT(1) FROM board_tasks WHERE id = ? AND `+poolClosedToSQL, taskID, subscriberID)
	return err == nil && n > 0
}

// claimOne tries to claim one candidate in a transaction. A candidate whose dependencies are not met is put back to blocked (stale queue metadata) and not claimed; one that was taken meanwhile is not
// claimed either; both say false with no error, so the claim goes on to the next. When the subscriber took another task meanwhile the answer is errSlotHeld.
func (s *Store) claimOne(ctx context.Context, project, subscriberID string, taskID int64, now string) (claimed bool, err error) {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return false, err
	}
	inputs, ready, err := dependencyInputs(ctx, tx, taskID)
	if err != nil {
		tx.Rollback()
		return false, err
	}
	if !ready {
		// Reconcile stale queue metadata and continue searching this claim.
		if _, err := tx.ExecContext(ctx, "UPDATE board_tasks SET status = 'blocked', edited_at = ? WHERE id = ? AND board_id = ? AND status = 'pending'", nowUTC(), taskID, project); err != nil {
			tx.Rollback()
			return false, err
		}
		return false, tx.Commit()
	}
	result, err := tx.ExecContext(ctx,
		`UPDATE board_tasks SET status = 'in_progress', assigned_to = ?, claimed_at = ?, last_activity_at = ?
		 WHERE id = ? AND board_id = ? AND status = 'pending' AND NOT `+heldSQL+`
		   AND (assigned_to = ? OR assigned_to IS NULL OR assigned_to = '')
		   AND NOT `+poolClosedToSQL+`
		   AND NOT EXISTS (SELECT 1 FROM board_tasks WHERE board_id = ? AND assigned_to = ? AND `+holdsSlotSQL+`)`,
		subscriberID, now, now, taskID, project, subscriberID, subscriberID, project, subscriberID)
	if err != nil {
		tx.Rollback()
		return false, err
	}
	n, _ := result.RowsAffected()
	if n == 0 {
		var hasActive int
		tx.GetContext(ctx, &hasActive, `SELECT COUNT(*) FROM board_tasks WHERE board_id = ? AND assigned_to = ? AND `+holdsSlotSQL, project, subscriberID)
		held := s.slotHeldError(ctx, tx, project, subscriberID)
		tx.Rollback()
		if hasActive > 0 {
			return false, held
		}
		return false, nil
	}
	if _, err := tx.ExecContext(ctx, `UPDATE board_tasks SET parked_reason = NULL, parked_until = NULL, parked_at = NULL WHERE id = ? AND board_id = ? AND parked_reason = ?`, taskID, project, BacklogReason); err != nil { // claiming a backlog task by number promotes it (#21701)
		tx.Rollback()
		return false, err
	}
	if err := noteStep(ctx, tx, project, taskID, StepClaimed, subscriberID, "", ""); err != nil { // who took it, and when (#25366)
		tx.Rollback()
		return false, err
	}
	if err := snapshotClaimWorkflow(ctx, tx, project, taskID, inputs); err != nil {
		tx.Rollback()
		return false, err
	}
	return true, tx.Commit()
}

// snapshotClaimWorkflow stores, with the claim, what the claimer is told: the board's working mode (once) and its instructions, and the inputs the dependencies give.
func snapshotClaimWorkflow(ctx context.Context, tx *sqlx.Tx, project string, taskID int64, inputs []TaskInput) error {
	w, err := loadWorkflow(ctx, tx, taskID)
	if err != nil {
		return err
	}
	if w.TeamMode == nil {
		mode, err := loadWorkingMode(ctx, tx, project)
		if err != nil {
			return err
		}
		w.TeamMode = &mode
		w.Instructions += "\n\nTeam working instructions:\n" + joinModeInstruction(ReviewTagRule, mode.Instructions) // every team, with no setting (#11424): what is the Operator's to look at, and what is not
	}
	w.Inputs = inputs
	// #13566: not a writer of what the team's artifact list reads (lst_art_refs: the task's artifacts and the completion review's submitter, time and artifacts, and the columns of a task that has artifacts): the inputs seen at a claim: not artifacts
	return saveWorkflow(ctx, tx, taskID, w)
}

// recordClaimSession links a claimed task to its claimer's live session, when the claimer has one (best effort).
func (s *Store) recordClaimSession(ctx context.Context, project, subscriberID string, taskID int64) {
	if s.sessionsDB == nil {
		return
	}
	var sessionName string
	if err := s.db.GetContext(ctx, &sessionName, `SELECT session_name FROM board_subscribers WHERE subscriber_id = ? AND project = ? AND is_active = 1 LIMIT 1`, subscriberID, project); err != nil || sessionName == "" {
		return
	}
	sessionUUID := naming.SessionIDFromName(sessionName)
	var exists int
	if err := s.sessionsDB.GetContext(ctx, &exists, `SELECT 1 FROM live_sessions WHERE session_id = ? AND status = 'active' LIMIT 1`, sessionUUID); err == nil {
		s.db.ExecContext(ctx, `UPDATE board_tasks SET session_id = ? WHERE id = ? AND board_id = ?`, sessionUUID, taskID, project)
	}
}

// TouchActiveTask records activity by an agent without changing task state.
// It is intentionally best-effort: activity tracking must never block the
// agent's normal board operation.
func (s *Store) TouchActiveTask(ctx context.Context, project, subscriberID string) error {
	if project == "" || subscriberID == "" {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `UPDATE board_tasks SET last_activity_at = ?
		WHERE board_id = ? AND assigned_to = ? AND `+holdsSlotSQL, nowUTC(), project, subscriberID)
	return err
}

// TouchTask records activity for a specific active task.
func (s *Store) TouchTask(ctx context.Context, project string, taskID int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE board_tasks SET last_activity_at = ?
		WHERE board_id = ? AND id = ? AND status = 'in_progress'`, nowUTC(), project, taskID)
	return err
}

// CompleteTask marks a task as completed. Pending tasks can be completed
// without being claimed first: the operator is never prompted to claim the
// tasks assigned to them, and just marks them done.
// CompleteTask has no production caller: it is exported for tests in background, cmd/coral-board, server, server/routes.
func (s *Store) CompleteTask(ctx context.Context, project string, taskID int64, subscriberID string, message *string) (*Task, error) {
	return s.CompleteTaskWithArtifacts(ctx, project, taskID, subscriberID, message, "success", nil)
}

// ErrTaskReassignRefused: the task is in a state that cannot be reassigned (finished, or a candidate under review). The routes answer 409 with the reason, which says what to do instead (#12869).
var ErrTaskReassignRefused = errors.New("this task cannot be reassigned")

// NotAssigneeError is a refusal to complete a task assigned to someone else: a permission refusal (the routes answer 403), not a malformed request.
type NotAssigneeError struct{ Msg string }

func (e *NotAssigneeError) Error() string { return e.Msg }

// ReassignTask resets a task back to pending, optionally with a new assignee.
// Works on pending, in_progress, or blocked tasks, preserving blocked status.
// If assignee is empty, the task becomes unassigned.
func (s *Store) ReassignTask(ctx context.Context, project string, taskID int64, assignee string) (*Task, error) {
	return s.ReassignTaskBy(ctx, project, taskID, assignee, "")
}

// ReassignTaskBy is ReassignTask with who did it, for the task's steps (#25366): "" when the caller does not say.
func (s *Store) ReassignTaskBy(ctx context.Context, project string, taskID int64, assignee, actor string) (*Task, error) {
	actor = storedActor(ctx, actor) // task #29403
	// A review task's reviewer is a place in the reviewed task's round: it moves together with the round's name for it, so it has its own path (#14866; it was refused before, #5191).
	if w, err := loadWorkflow(ctx, s.db, taskID); err == nil && w.ReviewOf > 0 {
		return s.reassignReviewTask(ctx, project, taskID, w.ReviewOf, assignee)
	}
	var assignPtr *string
	if assignee != "" {
		assignPtr = &assignee
	}
	result, err := s.db.ExecContext(ctx,
		`UPDATE board_tasks
		 SET status = CASE WHEN status = 'blocked' THEN 'blocked' ELSE 'pending' END, assigned_to = ?, claimed_at = NULL, session_id = NULL
		 WHERE id = ? AND board_id = ? AND status IN ('pending', 'in_progress', 'blocked') AND NOT EXISTS (SELECT 1 FROM task_workflows w WHERE w.task_id=board_tasks.id AND json_extract(w.data,'$.completion_review') IS NOT NULL)`,
		assignPtr, taskID, project)
	if err != nil {
		return nil, err
	}
	n, _ := result.RowsAffected()
	if n == 0 {
		return nil, s.reassignRefusal(ctx, project, taskID)
	}
	if err := noteStep(ctx, s.db, project, taskID, StepAssigned, actor, assignee, ""); err != nil { // who assigned it to whom (#25366)
		return nil, err
	}

	return s.getTaskByID(ctx, project, taskID)
}

// reassignRefusal says why task taskID could not be reassigned, and what moves it instead (#12869): a task in review is moved by naming reviewers or completing it, never by reassigning it (that would drop its
// candidate and its reviewers); a finished one is finished; one that is not there is not found.
func (s *Store) reassignRefusal(ctx context.Context, project string, taskID int64) error {
	t, err := s.getTaskByID(ctx, project, taskID)
	if err != nil || t == nil {
		return fmt.Errorf("task #%d is not on this board", taskID)
	}
	holder := ""
	if t.AssignedTo != nil {
		holder = *t.AssignedTo
	}
	switch t.Status {
	case "review_pending":
		return fmt.Errorf("%w: task #%d is in review (held by %s): reassigning would drop its candidate and its reviewers. The orchestrator moves it with: coral-board task review %d --to \"Name\" (name the reviewers), or completes it with: coral-board task complete %d", ErrTaskReassignRefused, taskID, holder, taskID, taskID)
	case "completed", "skipped", "cancelled", "canceled":
		return fmt.Errorf("%w: task #%d is %s", ErrTaskReassignRefused, taskID, t.Status)
	}
	return fmt.Errorf("%w: task #%d is %s with a candidate under review: its reviewers decide it (coral-board task review %d --to \"Name\" changes them)", ErrTaskReassignRefused, taskID, t.Status, taskID)
}

// TaskUpdate holds optional fields for updating a task.
// TaskUpdate holds optional fields for updating a task.
type TaskUpdate struct {
	Editor     string     `json:"-"`
	Title      *string    `json:"title,omitempty"`
	Body       *string    `json:"body,omitempty"`
	Priority   *string    `json:"priority,omitempty"`
	AssignedTo *string    `json:"assigned_to,omitempty"`
	BlockedBy  *[]TaskDep `json:"blocked_by,omitempty"`
}

// UpdateTask applies partial updates to a pending, in_progress, or blocked task.
// If AssignedTo changes on an in_progress task, the task resets to pending.
// Returns (updatedTask, previousStatus, error) so the handler can detect status transitions.
func (s *Store) UpdateTask(ctx context.Context, project string, taskID int64, updates TaskUpdate, maxDepth int) (*Task, string, error) {
	task, err := s.getTaskByID(ctx, project, taskID)
	if err != nil {
		return nil, "", fmt.Errorf("task #%d not found", taskID)
	}
	if task.Status == "completed" || task.Status == "skipped" || task.Status == "review_pending" {
		return nil, "", fmt.Errorf("task #%d cannot be edited (status: %s)", taskID, task.Status)
	}
	prevStatus := task.Status
	if updates.BlockedBy != nil && task.Status == "in_progress" {
		return nil, "", fmt.Errorf("dependencies can only change before a task starts")
	}

	setClauses := []string{}
	args := []any{}

	if updates.Title != nil {
		if *updates.Title == "" {
			return nil, "", fmt.Errorf("title cannot be empty")
		}
		setClauses = append(setClauses, "title = ?")
		args = append(args, *updates.Title)
	}
	if updates.Body != nil {
		setClauses = append(setClauses, "body = ?")
		args = append(args, *updates.Body)
	}
	if updates.Priority != nil {
		if err := checkPriority(*updates.Priority); err != nil {
			return nil, "", err
		}
		setClauses = append(setClauses, "priority = ?")
		args = append(args, *updates.Priority)
	}
	if updates.AssignedTo != nil {
		setClauses = append(setClauses, "assigned_to = ?")
		if *updates.AssignedTo == "" {
			args = append(args, nil)
		} else {
			args = append(args, *updates.AssignedTo)
		}
		if task.Status == "in_progress" {
			setClauses = append(setClauses, "status = 'pending'", "claimed_at = NULL", "session_id = NULL")
		}
	}

	// Handle blocked_by updates
	if updates.BlockedBy != nil {
		if maxDepth <= 0 {
			maxDepth = 3
		}
		if err := s.AddTaskDependencies(ctx, project, taskID, *updates.BlockedBy, maxDepth); err != nil {
			return nil, "", err
		}
	}
	if len(setClauses) > 0 {
		setClauses = append(setClauses, "edited_at = ?") // the edit moves updated_at (#5819)
		args = append(args, nowUTC())
		query := fmt.Sprintf("UPDATE board_tasks SET %s WHERE id = ? AND board_id = ? AND status NOT IN ('completed', 'skipped', 'review_pending') AND NOT EXISTS (SELECT 1 FROM task_workflows w WHERE w.task_id=board_tasks.id AND json_extract(w.data,'$.completion_review') IS NOT NULL)", strings.Join(setClauses, ", "))
		args = append(args, taskID, project)
		tx, err := s.db.BeginTxx(ctx, nil)
		if err != nil {
			return nil, "", err
		}
		defer tx.Rollback()
		beforeText, err := readTaskText(ctx, tx, taskID)
		if err != nil {
			return nil, "", err
		}
		result, err := tx.ExecContext(ctx, query, args...)
		if err != nil {
			return nil, "", err
		}
		if n, _ := result.RowsAffected(); n == 0 {
			return nil, "", fmt.Errorf("task has already finished")
		}
		afterText, err := readTaskText(ctx, tx, taskID)
		if err != nil {
			return nil, "", err
		}
		editor := updates.Editor
		if editor == "" {
			editor = "System"
		}
		if err = recordTaskText(ctx, tx, taskID, editor, beforeText, afterText); err != nil {
			return nil, "", err
		}
		if err = tx.Commit(); err != nil {
			return nil, "", err
		}
	}

	result, err := s.getTaskByID(ctx, project, taskID)
	if err != nil {
		return nil, "", err
	}
	return result, prevStatus, nil
}

// PublishTask transitions a draft task to pending or blocked based on its dependencies.
func (s *Store) PublishTask(ctx context.Context, project string, taskID int64) (*Task, error) {
	task, err := s.getTaskByID(ctx, project, taskID)
	if err != nil {
		return nil, fmt.Errorf("task #%d not found", taskID)
	}
	if task.Status != "draft" {
		return nil, fmt.Errorf("task #%d is not a draft (status: %s)", taskID, task.Status)
	}

	// Check if task has unresolved dependencies.
	_, ready, err := dependencyInputs(ctx, s.db, taskID)
	if err != nil {
		return nil, err
	}
	newStatus := "pending"
	if !ready {
		newStatus = "blocked"
	}

	result, err := s.db.ExecContext(ctx,
		"UPDATE board_tasks SET status = ? WHERE id = ? AND board_id = ? AND status = 'draft'",
		newStatus, taskID, project) // not an edit: every new task is published here as it is created
	if err != nil {
		return nil, err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return nil, fmt.Errorf("task is no longer a draft")
	}

	return s.getTaskByID(ctx, project, taskID)
}

// CancelTask marks a task as skipped. Can cancel pending, in_progress, or blocked tasks.
func (s *Store) CancelTask(ctx context.Context, project string, taskID int64, subscriberID string, message *string) (*Task, error) {
	subscriberID = storedActor(ctx, subscriberID) // a server collaborator's cancel is theirs (task #29403)
	now := nowUTC()
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx,
		`UPDATE board_tasks
		 SET status = 'skipped', completed_by = ?, completion_message = ?, completed_at = ?
		 WHERE id = ? AND board_id = ? AND status IN ('pending', 'in_progress', 'blocked', 'draft', 'review_pending')`,
		subscriberID, message, now, taskID, project)
	if err != nil {
		return nil, err
	}
	n, _ := result.RowsAffected()
	if n == 0 {
		return nil, fmt.Errorf("task #%d cannot be cancelled (already completed or not found)", taskID)
	}
	if err := noteStep(ctx, tx, project, taskID, StepCancelled, subscriberID, "", ptr.Value(message)); err != nil { // (#25366)
		return nil, err
	}
	if w, err := loadWorkflow(ctx, tx, taskID); err == nil {
		if err := closeReviewTasks(ctx, tx, project, taskID, w, subscriberID, "cancelled"); err != nil {
			return nil, err
		}
	}
	if err := resolveCompletedTask(ctx, tx, taskID); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}

	s.computeAndStoreTaskCost(ctx, project, taskID)

	return s.getTaskByID(ctx, project, taskID)
}

// sortOpenStates orders the open tasks by priority (openStatesPriority), then id. A Task is a wide struct: sorting the slice itself swaps hundreds of bytes per move, so the order is made over a small key (rank, id,
// place) and the tasks are placed once.
func sortOpenStates(tasks []Task) []Task {
	type key struct {
		rank  int8
		id    int64
		place int32
	}
	keys := make([]key, len(tasks))
	for i := range tasks {
		keys[i] = key{int8(openStatesPriority(tasks[i].Priority)), tasks[i].ID, int32(i)}
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].rank != keys[j].rank {
			return keys[i].rank < keys[j].rank
		}
		return keys[i].id < keys[j].id
	})
	out := make([]Task, len(tasks))
	for i, k := range keys {
		out[i] = tasks[k.place]
	}
	return out
}

// OpenSelfTask is an open task its creator made for itself (created_by and assigned_to are the same member).
type OpenSelfTask struct {
	ID    int64  `db:"id"`
	Title string `db:"title"`
}

// OpenSelfTasks are the open tasks agent created for itself on a board, oldest first: what the per-agent cap and the one-per-title rule of task add --self (#11247) read.
func (s *Store) OpenSelfTasks(ctx context.Context, project, agent string) ([]OpenSelfTask, error) {
	var tasks []OpenSelfTask
	err := s.reader().SelectContext(ctx, &tasks, `SELECT id, title FROM board_tasks WHERE board_id = ? AND created_by = ? AND assigned_to = ? AND `+openTaskStatusSQL+` ORDER BY id`, project, agent, agent)
	return tasks, err
}
