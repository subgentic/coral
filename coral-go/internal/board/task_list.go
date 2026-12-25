package board

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/timefmt"
	"strconv"
	"strings"
	"time"
)

// The board task list (#3269). A long-lived board has thousands of finished tasks, and
// the full Task carries its body, completion message and workflow (team instructions
// repeated per task): one board's full list was 17.6 MB, polled every 10 s by each open
// dashboard. The list endpoint now returns TaskListItem pages; the full task stays at the
// task-detail endpoint.

// Task list filters.
const (
	TaskListDefault   = ""          // the open tasks in priority order (paged when there are more than a page), then the done tasks
	TaskListOpen      = "open"      // open tasks only, paged by id
	TaskListCompleted = "completed" // done tasks only (completed or skipped), newest first
	TaskListAll       = "all"       // every task, paged by id, newest first
)

const (
	// TaskListDefaultLimit and TaskListMaxLimit bound a page.
	TaskListDefaultLimit = 50
	TaskListMaxLimit     = 200
)

// ErrBadTaskListQuery is returned for an unknown status filter, or a cursor this store
// did not issue (or issued for another filter): the caller's mistake, not the store's.
var ErrBadTaskListQuery = errors.New("invalid task list query")

// The open and done conditions split every status the board_tasks CHECK allows.
// The done condition is written out literally in the queries below so SQLite can use the
// partial index idx_board_tasks_done, which has the same WHERE clause.
const (
	openTaskStatusSQL = `status IN ('pending', 'in_progress', 'blocked', 'draft', 'review_pending')`
	doneTaskStatusSQL = `status IN ('completed', 'skipped')`
)

// TaskListItem is one row of the task list: what a list view shows, never the body,
// completion message or workflow text. Outcome and ReviewRequested are the two workflow
// facts a row displays.
type TaskListItem struct {
	ID              int64    `db:"id" json:"id"`
	Revision        int      `db:"revision" json:"revision"`
	BoardID         string   `db:"board_id" json:"board_id"`
	Title           string   `db:"title" json:"title"`
	BodyPreview     string   `db:"body_preview" json:"body_preview,omitempty"`
	Status          string   `db:"status" json:"status"`
	Priority        string   `db:"priority" json:"priority"`
	CreatedBy       string   `db:"created_by" json:"created_by"`
	CreatedPerson   string   `db:"-" json:"created_person,omitempty"` // who made it and who acted last, as opaque person keys (task #25367)
	LastPerson      string   `db:"-" json:"last_person,omitempty"`
	LastVerb        string   `db:"-" json:"last_verb,omitempty"`
	AssignedTo      *string  `db:"assigned_to" json:"assigned_to"`
	CompletedBy     *string  `db:"completed_by" json:"completed_by,omitempty"`
	CreatedAt       string   `db:"created_at" json:"created_at"`
	ClaimedAt       *string  `db:"claimed_at" json:"claimed_at,omitempty"`
	CompletedAt     *string  `db:"completed_at" json:"completed_at,omitempty"`
	SessionID       *string  `db:"session_id" json:"session_id,omitempty"`
	GoalID          *int64   `db:"goal_id" json:"goal_id,omitempty"`
	CostUSD         *float64 `db:"cost_usd" json:"cost_usd,omitempty"`
	Outcome         string   `db:"outcome" json:"outcome,omitempty"`
	ReviewRequested bool     `db:"review_requested" json:"review_requested,omitempty"`
	// Parked: set aside right now (a reason, and no end or one still to come), whatever its status says (task #29400): a parked task keeps its status and owner, so "in_progress" alone cannot tell it from the active one.
	Parked bool `db:"-" json:"parked,omitempty"`
	// ParkedReason and ParkedUntil: a parked task (park.go) holds no slot, so a list says "Waiting" for it, not "In progress" (#11659).
	ParkedReason *string `db:"parked_reason" json:"parked_reason,omitempty"`
	ParkedUntil  *string `db:"parked_until" json:"parked_until,omitempty"`
	// NotBefore and HandoffDeadline: the task's earliest start and the time by which someone must have claimed it (schedule.go, task #29401).
	NotBefore       *string `db:"not_before" json:"not_before,omitempty"`
	HandoffDeadline *string `db:"handoff_deadline" json:"handoff_deadline,omitempty"`
	// WorkedBy: who did the work, as Task.WorkedBy says it (the author a review took the task from, else who completed it, else the assignee).
	WorkedBy string `db:"worked_by" json:"worked_by,omitempty"`
	// UpdatedAt: when the task last changed (updatedAtSQL); the Tasks tab's Updated column.
	UpdatedAt string `db:"updated_at" json:"updated_at"`
	// TargetRelease, ShippedIn and ReleaseState: the task's release label, as Task says it (task_release.go, #25154, #25193).
	TargetRelease string `db:"-" json:"target_release,omitempty"`
	ShippedIn     string `db:"-" json:"shipped_in,omitempty"`
	ReleaseState  string `db:"-" json:"release_state,omitempty"`
	// Pool: the pool a task with no assignee waits in (goal #474), by name; absent for a task with an assignee.
	Pool string `db:"-" json:"pool,omitempty"`
	// Verification: a finished task's verification state, as Task.Verification says it (loadListVerification); absent for any other task.
	Verification *Verification `db:"-" json:"verification,omitempty"`
	BlockedBy    []TaskDep     `db:"-" json:"blocked_by,omitempty"`
	// Reviewers: who reviews the task, from its newest review round (the open one, else the last): the Tasks tab's Who column (#8501). Absent for a task that was never in review.
	Reviewers []string `db:"-" json:"reviewers,omitempty"`
	// ArtifactCount: how many distinct artifacts the task's own results hold (its completion's and its review's, each stored object or link once): the Tasks tab's file count (#8579). Absent for none.
	ArtifactCount int `db:"-" json:"artifact_count,omitempty"`
	// ArtifactRows is the workflow's distinct artifact count (its lst_artifacts column); ArtifactCount is it unless the exact counter says otherwise (fillListArtifactCounts).
	ArtifactRows int `db:"artifact_rows" json:"-"`
	// ReviewersJSON is the reviewers as the query reads them (a JSON array of names); fillListReviewers turns it into Reviewers.
	ReviewersJSON string `db:"reviewers_json" json:"-"`
	// The review pool (#8957): the areas a review is tagged with, whether it still waits in the pool for its reviewers (review_pending only), and how many it wants (omitted for one).
	ReviewAreas     []string `db:"-" json:"review_areas,omitempty"`
	ReviewInPool    bool     `db:"review_in_pool" json:"review_in_pool,omitempty"`
	ReviewersWanted int      `db:"reviewers_wanted" json:"reviewers_wanted,omitempty"`
	ReviewAreasJSON string   `db:"review_areas_json" json:"-"`
	// WaitingOn: what an open task's owner waits on (task wait-on, #21697), as Task.Workflow.WaitingOn says it; absent for any other task.
	WaitingOn *TaskWaitOn `db:"-" json:"waiting_on,omitempty"`
}

// TaskListPage is one page of the task list.
type TaskListPage struct {
	Tasks []TaskListItem `json:"tasks"`
	// NextCursor continues the paged part of the list (the done tasks, for the default
	// filter); empty when there is nothing more.
	NextCursor     string `json:"next_cursor"`
	TotalOpen      int    `json:"total_open"`
	TotalCompleted int    `json:"total_completed"`
	// CompletedSince: with counts=1 and a since, the tasks completed (done, not skipped) at or after it: the client's "finished today", which its Open count adds to the open tasks (#15340).
	CompletedSince *int `json:"completed_since,omitempty"`
}

// TaskListQuery selects a page. Limit is clamped to [1, TaskListMaxLimit]; 0 means the default.
type TaskListQuery struct {
	Status string
	Limit  int
	Cursor string
}

// taskListColumns selects a TaskListItem. body_preview is the first 200 characters (the
// row tooltip); the workflow's facts (outcome, reviewers, artifact count...) are its lst_* columns (task_list_facts.go), never its JSON.
const taskListColumns = `t.id, t.revision, t.board_id, t.title,
	COALESCE(SUBSTR(t.body, 1, 200), '') AS body_preview,
	t.status, t.priority, t.created_by, t.assigned_to, t.completed_by, t.created_at, t.claimed_at,
	t.completed_at, t.session_id, t.goal_id, t.cost_usd,
	COALESCE(w.lst_outcome, '') AS outcome,
	COALESCE(w.lst_review_requested, 0) AS review_requested,
	t.parked_reason, t.parked_until, t.not_before, t.handoff_deadline,
	CASE WHEN COALESCE(w.lst_author, '') != '' THEN w.lst_author
	     WHEN t.status = 'completed' AND COALESCE(t.completed_by, '') != '' THEN t.completed_by
	     ELSE COALESCE(t.assigned_to, '') END AS worked_by,
	` + prefixedUpdatedAtSQL + ` AS updated_at,
	COALESCE(w.lst_reviewers, '[]') AS reviewers_json,
	COALESCE(w.lst_artifacts, 0) AS artifact_rows,
	COALESCE(w.lst_review_areas, '[]') AS review_areas_json,
	CASE WHEN t.status = 'review_pending' AND COALESCE(w.lst_in_pool, 0) = 1 THEN 1 ELSE 0 END AS review_in_pool,
	COALESCE(w.lst_wanted, 0) AS reviewers_wanted
	FROM board_tasks t LEFT JOIN task_workflows w ON w.task_id = t.id`

// ListTaskPage returns a page of the board's task list. Each page costs O(limit) rows:
// done tasks come newest first from idx_board_tasks_done, the other filters walk the
// primary key.
func (s *Store) ListTaskPage(ctx context.Context, project string, q TaskListQuery) (*TaskListPage, error) {
	limit := q.Limit
	if limit <= 0 {
		limit = TaskListDefaultLimit
	}
	if limit > TaskListMaxLimit {
		limit = TaskListMaxLimit
	}
	if _, err := s.ReleaseLapsedParks(ctx, project); err != nil { // a park whose end passed: one task in progress per owner before the list says so (#11659)
		return nil, err
	}
	page := &TaskListPage{Tasks: []TaskListItem{}}
	var err error
	switch q.Status {
	case TaskListDefault:
		// The open tasks in priority order, then the newest done ones. A board whose open set fits one page (the usual one) gets every open task and the first page of done tasks; a bigger open set is paged,
		// so a poll of a board with 1,500 open tasks costs one page, not 6.7 MB (#9121): see defaultTaskPage.
		page.Tasks, page.NextCursor, err = s.defaultTaskPage(ctx, project, q.Cursor, limit)
	case TaskListCompleted:
		page.Tasks, page.NextCursor, err = s.doneTaskPage(ctx, project, q.Cursor, limit)
	case TaskListOpen, TaskListAll:
		page.Tasks, page.NextCursor, err = s.idTaskPage(ctx, project, q.Status, q.Cursor, limit)
	default:
		return nil, fmt.Errorf("%w: unknown status %q (use open, completed or all)", ErrBadTaskListQuery, q.Status)
	}
	if err != nil {
		return nil, err
	}
	s.loadListVerification(ctx, page.Tasks)
	s.fillListReleases(ctx, page.Tasks)
	s.fillListPools(ctx, page.Tasks)
	s.fillListWaitingOn(ctx, page.Tasks)
	fillListParked(page.Tasks)
	fillListReviewers(page.Tasks)
	s.fillListArtifactCounts(ctx, page.Tasks)
	if err := s.loadListBlockedBy(ctx, page.Tasks); err != nil {
		return nil, err
	}
	if page.TotalOpen, page.TotalCompleted, err = s.taskListTotals(ctx, project); err != nil {
		return nil, err
	}
	return page, nil
}

// taskListTotals counts the board's open and done tasks with one grouped count over its (board_id, status) index entries, never a task row: the whole-board SUM it replaced took 0.9 ms on 5,000 tasks, this 0.4 ms (#9113).
func (s *Store) taskListTotals(ctx context.Context, project string) (open, done int, err error) {
	var rows []struct {
		Status string `db:"status"`
		N      int    `db:"n"`
	}
	if err = s.reader().SelectContext(ctx, &rows, `SELECT status, COUNT(*) AS n FROM board_tasks WHERE board_id = ? GROUP BY status`, project); err != nil {
		return 0, 0, err
	}
	for _, r := range rows {
		switch r.Status {
		case "completed", "skipped":
			done += r.N
		default:
			open += r.N
		}
	}
	return open, done, nil
}

// TaskCounts is a page with no tasks and the board's two totals (GET /api/board/{project}/tasks?counts=1, #9100): the team page's tab
// counts read only these, and the page they used to ask for held every open task of the board.
func (s *Store) TaskCounts(ctx context.Context, project, since string) (*TaskListPage, error) {
	open, done, err := s.taskListTotals(ctx, project)
	if err != nil {
		return nil, err
	}
	page := &TaskListPage{Tasks: []TaskListItem{}, TotalOpen: open, TotalCompleted: done}
	if since != "" {
		n, err := s.completedSince(ctx, project, since)
		if err != nil {
			return nil, err
		}
		page.CompletedSince = &n
	}
	return page, nil
}

// completedSince counts the completed tasks of a board finished at or after since, both read as times: stored completed_at texts are "...:05Z" or "...:05.5Z" and a text comparison puts "05.5Z" before "05Z", so a fraction of a
// second at the boundary would count a task on the wrong side (#15461, Security on #15340). The text bound only narrows the rows (a second early, without its "Z"); each is then parsed and compared as an instant.
func (s *Store) completedSince(ctx context.Context, project, since string) (int, error) {
	from, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(since))
	if err != nil {
		return 0, err
	}
	var stored []string
	if err := s.reader().SelectContext(ctx, &stored, `SELECT completed_at FROM board_tasks WHERE board_id = ? AND status = 'completed' AND completed_at >= ?`, project, windowBound(from.Add(-time.Second).UTC().Truncate(time.Second).UTC().Format(timefmt.Layout))); err != nil {
		return 0, err
	}
	n := 0
	for _, at := range stored {
		if t, err := time.Parse(time.RFC3339Nano, at); err == nil && !t.Before(from) {
			n++
		}
	}
	return n, nil
}

// openRankSQL orders the open tasks by priority (critical first); an unknown priority sorts last. It is the order the default list has always had.
const openRankSQL = `COALESCE(CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 END, 4)`

func priorityRank(p string) int {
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
	return 4
}

// defaultTaskPage pages the default list: the open tasks by (priority, id), `limit` at a time, then the done tasks newest first. Without a cursor, an open set that fits the page comes whole with the first page of
// done tasks after it (what the dashboard has always drawn from one read); a bigger one comes as its first `limit` tasks with a cursor ("p", the last task's priority and id) that continues the open set. The page that
// ends the open set is followed by the first page of done tasks, whose cursor ("d") continues them. Each page costs the open set's index walk and a sort of the open rows, never the done history.
func (s *Store) defaultTaskPage(ctx context.Context, project, cursor string, limit int) ([]TaskListItem, string, error) {
	if cursor != "" {
		if _, _, err := decodeTaskCursor(cursor, project, "d"); err == nil {
			return s.doneTaskPage(ctx, project, cursor, limit) // a done cursor: the rest of the done tasks
		}
	}
	where := `t.board_id = ? AND t.` + openTaskStatusSQL
	args := []any{project}
	if cursor != "" {
		rank, id, err := decodeTaskCursor(cursor, project, "p")
		if err != nil {
			return nil, "", err
		}
		r, convErr := strconv.Atoi(rank)
		if convErr != nil {
			return nil, "", fmt.Errorf("%w: bad cursor", ErrBadTaskListQuery)
		}
		where += ` AND (` + openRankSQL + ` > ? OR (` + openRankSQL + ` = ? AND t.id > ?))`
		args = append(args, r, r, id)
	}
	var rows []TaskListItem
	if err := s.reader().SelectContext(ctx, &rows, `SELECT `+taskListColumns+` WHERE `+where+`
		 ORDER BY `+openRankSQL+`, t.id ASC LIMIT ?`, append(args, limit+1)...); err != nil {
		return nil, "", err
	}
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1]
		return rows, encodeTaskCursor(project, "p", strconv.Itoa(priorityRank(last.Priority)), last.ID), nil
	}
	done, next, err := s.doneTaskPage(ctx, project, "", limit)
	if err != nil {
		return nil, "", err
	}
	return append(rows, done...), next, nil
}

// doneTaskPage pages the done tasks by (completed_at DESC, id DESC). A task finished while
// a client pages gets the newest completed_at, so it lands on page one and never shifts
// the pages after the cursor. Rows without completed_at (none are written today) sort last.
func (s *Store) doneTaskPage(ctx context.Context, project, cursor string, limit int) ([]TaskListItem, string, error) {
	where := `t.board_id = ? AND t.` + doneTaskStatusSQL
	args := []any{project}
	if cursor != "" {
		at, id, err := decodeTaskCursor(cursor, project, "d")
		if err != nil {
			return nil, "", err
		}
		if at == "" {
			where += ` AND t.completed_at IS NULL AND t.id < ?`
			args = append(args, id)
		} else {
			where += ` AND (t.completed_at < ? OR (t.completed_at = ? AND t.id < ?) OR t.completed_at IS NULL)`
			args = append(args, at, at, id)
		}
	}
	var rows []TaskListItem
	if err := s.reader().SelectContext(ctx, &rows, `SELECT `+taskListColumns+` WHERE `+where+`
		 ORDER BY t.completed_at DESC, t.id DESC LIMIT ?`, append(args, limit+1)...); err != nil {
		return nil, "", err
	}
	if len(rows) <= limit {
		return rows, "", nil
	}
	rows = rows[:limit]
	last := rows[limit-1]
	at := ""
	if last.CompletedAt != nil {
		at = *last.CompletedAt
	}
	return rows, encodeTaskCursor(project, "d", at, last.ID), nil
}

// idTaskPage pages open tasks oldest first, or every task newest first, by id.
func (s *Store) idTaskPage(ctx context.Context, project, status, cursor string, limit int) ([]TaskListItem, string, error) {
	kind, where, order, cmp := "a", `t.board_id = ?`, `t.id DESC`, `<`
	if status == TaskListOpen {
		kind, where, order, cmp = "o", `t.board_id = ? AND t.`+openTaskStatusSQL, `t.id ASC`, `>`
	}
	args := []any{project}
	if cursor != "" {
		_, id, err := decodeTaskCursor(cursor, project, kind)
		if err != nil {
			return nil, "", err
		}
		where += ` AND t.id ` + cmp + ` ?`
		args = append(args, id)
	}
	var rows []TaskListItem
	if err := s.reader().SelectContext(ctx, &rows, `SELECT `+taskListColumns+` WHERE `+where+`
		 ORDER BY `+order+` LIMIT ?`, append(args, limit+1)...); err != nil {
		return nil, "", err
	}
	if len(rows) <= limit {
		return rows, "", nil
	}
	rows = rows[:limit]
	return rows, encodeTaskCursor(project, kind, "", rows[limit-1].ID), nil
}

// loadListVerification fills Verification for the finished items, from their workflows (one batched read), the way a full task's is.
func (s *Store) loadListVerification(ctx context.Context, items []TaskListItem) {
	var ids []int64
	for i := range items {
		if items[i].Status == "completed" {
			ids = append(ids, items[i].ID)
		}
	}
	if len(ids) == 0 {
		return
	}
	data, err := s.loadWorkflowData(ctx, ids)
	if err != nil {
		return
	}
	for i := range items {
		if items[i].Status != "completed" {
			continue
		}
		raw, found := data[items[i].ID]
		w, err := decodeWorkflow(raw, found)
		if err != nil {
			continue
		}
		t := &Task{Status: items[i].Status, CompletedBy: items[i].CompletedBy, CompletedAt: items[i].CompletedAt, AssignedTo: items[i].AssignedTo}
		finishWorkflow(t, w)
		items[i].Verification = t.Verification
	}
}

// fillListReviewers turns each item's reviewers_json into Reviewers (nothing for a task that was never in review).
func fillListReviewers(items []TaskListItem) {
	for i := range items {
		var names []string
		if json.Unmarshal([]byte(items[i].ReviewersJSON), &names) == nil && len(names) > 0 {
			items[i].Reviewers = names
		}
		var areas []string
		if json.Unmarshal([]byte(items[i].ReviewAreasJSON), &areas) == nil && len(areas) > 0 {
			items[i].ReviewAreas = areas
		}
	}
}

// ListNeedsReview is the board's tasks whose review is waiting (status review_pending), oldest first, in the shape of a task list page with no further pages (#8957: the team Tasks tab's Needs review
// filter). At most limit (the page maximum when 0).
func (s *Store) ListNeedsReview(ctx context.Context, project string, limit int) (*TaskListPage, error) {
	if limit <= 0 || limit > TaskListMaxLimit {
		limit = TaskListMaxLimit
	}
	page := &TaskListPage{Tasks: []TaskListItem{}}
	if err := s.reader().SelectContext(ctx, &page.Tasks, `SELECT `+taskListColumns+` WHERE t.board_id = ? AND t.status = 'review_pending' ORDER BY t.id ASC LIMIT ?`, project, limit); err != nil {
		return nil, err
	}
	s.loadListVerification(ctx, page.Tasks)
	fillListReviewers(page.Tasks)
	s.fillListArtifactCounts(ctx, page.Tasks)
	if err := s.loadListBlockedBy(ctx, page.Tasks); err != nil {
		return nil, err
	}
	if err := s.reader().QueryRowxContext(ctx, `SELECT
		 COALESCE(SUM(CASE WHEN `+openTaskStatusSQL+` THEN 1 ELSE 0 END), 0),
		 COALESCE(SUM(CASE WHEN `+doneTaskStatusSQL+` THEN 1 ELSE 0 END), 0)
		 FROM board_tasks WHERE board_id = ?`, project).Scan(&page.TotalOpen, &page.TotalCompleted); err != nil {
		return nil, err
	}
	return page, nil
}

// fillListArtifactCounts sets ArtifactCount: the exact counter's, when there is one, else the distinct count the workflow's lst_artifacts column holds (each stored object or link once, a piece of inline content
// once for its place, the way the task page's list collapses them, #8579).
func (s *Store) fillListArtifactCounts(ctx context.Context, items []TaskListItem) {
	if s.artifactCounter.Load() != nil { // the exact counts, a board at a time (a list is of one board; a goal's page too)
		boards := make([]string, len(items))
		for i := range items {
			boards[i] = items[i].BoardID
		}
		ctx = s.prepArtifactCounts(ctx, boards)
		byBoard := map[string]map[int64]int{}
		for i := range items {
			counts, seen := byBoard[items[i].BoardID]
			if !seen {
				counts, _ = s.exactArtifactCounts(ctx, items[i].BoardID)
				byBoard[items[i].BoardID] = counts
			}
			if counts != nil {
				items[i].ArtifactCount = counts[items[i].ID]
			}
		}
		return
	}
	for i := range items { // the count the workflow's columns hold: no document is read
		items[i].ArtifactCount = items[i].ArtifactRows
	}
}

// countDistinctArtifacts is how many artifacts a workflow's results hold, by identity: a managed object or a link once however often it is referenced, inline content once per place.
func countDistinctArtifacts(w *TaskWorkflow) int {
	seen := map[string]bool{}
	add := func(source string, refs []TaskArtifact) {
		for i, a := range refs {
			switch {
			case a.URI != "":
				seen["u:"+a.URI] = true
			case a.Content != "":
				seen[fmt.Sprintf("c:%s:%d", source, i)] = true
			}
		}
	}
	add("completion", w.Artifacts)
	if w.CompletionReview != nil {
		add("review", w.CompletionReview.Artifacts)
	}
	return len(seen)
}

// loadListBlockedBy fills BlockedBy for list items, with the same batched loader as Task.
func (s *Store) loadListBlockedBy(ctx context.Context, items []TaskListItem) error {
	if len(items) == 0 {
		return nil
	}
	tasks := make([]Task, len(items))
	for i := range items {
		tasks[i] = Task{ID: items[i].ID, BoardID: items[i].BoardID, Status: items[i].Status}
	}
	s.loadBlockedBy(ctx, tasks)
	for i := range items {
		items[i].BlockedBy = tasks[i].BlockedBy
	}
	return nil
}

// A cursor is opaque to clients: base64url of "<kind>|<board>|<completed_at>|<id>". kind ties
// it to the filter that issued it, so a cursor from one filter is refused by another; board
// (#3342) ties it to the board, so a cursor from board A is refused on board B rather than
// offsetting B's pages. A cursor from before #3342 (no board) is refused too: the dashboard's
// next poll hands out a fresh one.
func encodeTaskCursor(project, kind, at string, id int64) string {
	return base64.RawURLEncoding.EncodeToString([]byte(kind + "|" + cursorBoardTag(project) + "|" + at + "|" + strconv.FormatInt(id, 10)))
}

func decodeTaskCursor(cursor, project, kind string) (string, int64, error) {
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return "", 0, fmt.Errorf("%w: bad cursor", ErrBadTaskListQuery)
	}
	parts := strings.Split(string(raw), "|")
	if len(parts) != 4 || parts[0] != kind {
		return "", 0, fmt.Errorf("%w: bad cursor", ErrBadTaskListQuery)
	}
	if parts[1] != cursorBoardTag(project) {
		return "", 0, fmt.Errorf("%w: cursor is for another board", ErrBadTaskListQuery)
	}
	id, err := strconv.ParseInt(parts[3], 10, 64)
	if err != nil || id <= 0 {
		return "", 0, fmt.Errorf("%w: bad cursor", ErrBadTaskListQuery)
	}
	return parts[2], id, nil
}

// cursorBoardTag names the board in a cursor: a short hash, so any board name (one with a '|'
// included) fits the format and the cursor does not spell the name out.
func cursorBoardTag(project string) string {
	sum := sha256.Sum256([]byte(project))
	return hex.EncodeToString(sum[:8])
}

// fillListReleases puts the release label (planned, shipped, not found) on a page of list items; a failed read leaves the label off (#25193).
func (s *Store) fillListReleases(ctx context.Context, items []TaskListItem) {
	if len(items) == 0 {
		return
	}
	tasks := make([]Task, len(items))
	for i := range items {
		tasks[i] = Task{ID: items[i].ID, BoardID: items[i].BoardID}
	}
	if err := s.FillTargetReleases(ctx, tasks); err != nil {
		return
	}
	for i := range items {
		items[i].TargetRelease, items[i].ShippedIn, items[i].ReleaseState = tasks[i].TargetRelease, tasks[i].ShippedIn, tasks[i].ReleaseState
	}
}

// fillListPools names the pool of each item that waits in one (goal #474), from one query for the page; a failed read leaves the name off.
func (s *Store) fillListPools(ctx context.Context, items []TaskListItem) {
	if len(items) == 0 {
		return
	}
	ids := make([]any, len(items))
	marks := make([]string, len(items))
	for i := range items {
		ids[i], marks[i] = items[i].ID, "?"
	}
	var rows []struct {
		TaskID int64  `db:"task_id"`
		Name   string `db:"name"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT tp.task_id, p.name FROM board_task_pools tp JOIN board_pools p ON p.id = tp.pool_id WHERE tp.task_id IN (`+strings.Join(marks, ",")+`)`, ids...); err != nil {
		return
	}
	name := make(map[int64]string, len(rows))
	for _, r := range rows {
		name[r.TaskID] = r.Name
	}
	for i := range items {
		if items[i].AssignedTo == nil || *items[i].AssignedTo == "" {
			items[i].Pool = name[items[i].ID]
		}
	}
}

// fillListParked sets Parked on the items that are parked now.
func fillListParked(items []TaskListItem) {
	now := time.Now()
	for i := range items {
		t := Task{ParkedReason: items[i].ParkedReason, ParkedUntil: items[i].ParkedUntil}
		items[i].Parked = t.Parked(now)
	}
}
