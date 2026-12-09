// Listing and reading tasks, their live cost and their changes (moved out of board.go, #4998; no behaviour change).

package routes

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/httputil"
)

// ListTasks returns a page of the board's task list (#3269).
// GET /api/board/{project}/tasks?status=open|completed|all&limit=50&cursor=...
//
// Items carry list fields only (board.TaskListItem); the full task is at
// GET /api/board/{project}/tasks/{taskID}. With no status: every open task plus the
// newest done tasks, and next_cursor continues with status=completed. full=1 returns
// every task in full, as before pagination, for callers that need it.
func (h *BoardHandler) ListTasks(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	h.setBoardIdentity(w, r, project)
	q := r.URL.Query()
	if q.Get("full") == "1" && q.Get("goal") != "" {
		errBadRequest(w, "full=1 and goal cannot be combined: a goal's tasks are paged (limit, cursor)")
		return
	}
	if q.Get("full") == "1" {
		// Every task in full, but not without end: a viewer or an agent can ask for it (#4602). Past maxFullTaskRows the reply
		// is cut and says so; the paged list (no full=1) reaches the rest.
		tasks, more, err := h.bs.ListTasksCapped(r.Context(), project, maxFullTaskRows)
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		h.fillPersons(r, tasks)
		reply := map[string]any{"tasks": emptyIfNil(tasks)}
		if more {
			reply["truncated"] = true
		}
		writeJSON(w, http.StatusOK, reply)
		return
	}
	if g := q.Get("goal"); g != "" {
		h.listGoalTasks(w, r, project, g)
		return
	}
	if rel := q.Get("release"); rel != "" {
		h.listReleaseTasks(w, r, project, rel)
		return
	}
	if nr := q.Get("needs_review"); nr != "" && nr != "false" { // the tasks whose review is waiting (#8957)
		if nr != "true" {
			errBadRequest(w, "needs_review is true or false")
			return
		}
		if q.Get("status") != "" || q.Get("cursor") != "" {
			errBadRequest(w, "needs_review cannot be combined with status or cursor: it is one page of the reviews that wait")
			return
		}
		limit := 0
		if l := q.Get("limit"); l != "" {
			n, err := strconv.Atoi(l)
			if err != nil || n <= 0 {
				errBadRequest(w, "limit must be a positive number")
				return
			}
			limit = n
		}
		page, err := h.bs.ListNeedsReview(r.Context(), project, limit)
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		httputil.WriteJSONValidated(w, r, http.StatusOK, page)
		return
	}
	if q.Get("counts") == "1" {
		// Only the two totals (#9100): the team page's tab counts, not a page of rows. No other parameter goes with it.
		if q.Get("status") != "" || q.Get("cursor") != "" || q.Get("limit") != "" {
			errBadRequest(w, "counts=1 is the totals alone: it takes no status, cursor or limit")
			return
		}
		since := ""
		if v := q.Get("since"); v != "" { // the client's start of today: the tasks finished since then are part of its Open count (#15340)
			t, err := time.Parse(time.RFC3339, v)
			if err != nil {
				errBadRequest(w, "since must be a time like 2026-11-10T00:00:00Z")
				return
			}
			since = t.UTC().Format(time.RFC3339)
		}
		page, err := h.bs.TaskCounts(r.Context(), project, since)
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		httputil.WriteJSONValidated(w, r, http.StatusOK, page)
		return
	}
	query := board.TaskListQuery{Status: q.Get("status"), Cursor: q.Get("cursor")}
	if l := q.Get("limit"); l != "" {
		n, err := strconv.Atoi(l)
		if err != nil || n <= 0 {
			errBadRequest(w, "limit must be a positive number")
			return
		}
		query.Limit = n
	}
	page, err := h.bs.ListTaskPage(r.Context(), project, query)
	if errors.Is(err, board.ErrBadTaskListQuery) {
		errBadRequest(w, err.Error())
		return
	}
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if !isAgentCaller(r) {
		if err := h.bs.FillTaskListPersons(r.Context(), page.Tasks); err != nil {
			slog.Warn("could not read who made the tasks", "error", err)
		}
	}
	// Polled every 10 s per open board: an unchanged page is a 304 with no body (#3439).
	httputil.WriteJSONValidated(w, r, http.StatusOK, page)
}

// ListAllTasks returns the most recent tasks across all boards.
// GET /api/board/tasks?limit=100
//
// With no parameters (or only limit) the reply is the whole rows of the newest tasks, as it has always been. Any other
// parameter is the task query (queryAllTasks, board_task_query.go, #4540): filters, sort, cursor paging and a choice of fields.
func (h *BoardHandler) ListAllTasks(w http.ResponseWriter, r *http.Request) {
	if r.URL.RawQuery != "" && h.queryAllTasks(w, r) {
		return
	}
	// At most 500 whole rows (#4602; the task query path caps at 500 too, and 100 with long text). The same rows as the task query's first page (newest first), so the answer
	// can say how many tasks there are and where the next page starts: a request with no cursor answers as it always has, with total, has_more and next_cursor added (#13188).
	limit := clampLimit(queryInt(r, "limit", 100), 100, maxAllTasksRows)
	query, qerr := board.ParseTaskQuery(board.TaskQueryParams{})
	if qerr != nil {
		errInternalServer(w, qerr.Error())
		return
	}
	query.Limit = limit
	query.HideArchived = true // an archived team's tasks are not in the all-boards list (#21850)
	tasks, res, err := h.bs.QueryTaskRowsResult(r.Context(), query)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	total, err := h.bs.CountTaskQuery(r.Context(), query)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	ids := make([]string, len(tasks))
	for i := range tasks {
		ids[i] = tasks[i].BoardID
	}
	labels := h.bs.BoardLabels(r.Context(), ids)
	for i := range tasks {
		tasks[i].BoardLabel = labels[tasks[i].BoardID]
	}
	if err := h.bs.FillGoalTitles(r.Context(), tasks); err != nil {
		slog.Warn("could not read the goal titles of the tasks", "error", err)
	}
	h.fillReleases(r.Context(), tasks)
	h.fillPersons(r, tasks)
	out := map[string]any{"tasks": emptyIfNil(tasks), "total": total, "has_more": res.NextCursor != ""}
	if res.NextCursor != "" {
		out["next_cursor"] = res.NextCursor
	}
	writeJSON(w, http.StatusOK, out)
}

// ActiveTask returns the subscriber's current in-progress task.
func (h *BoardHandler) GetTask(w http.ResponseWriter, r *http.Request) {
	id, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil || id <= 0 {
		errBadRequest(w, "invalid task ID")
		return
	}
	if h.taskVersionRead(w, r, id) {
		return
	}
	task, err := h.bs.GetTask(r.Context(), urlParam(r, "project"), id)
	if err != nil {
		errNotFound(w, "task not found")
		return
	}
	h.addUploadedArtifacts(r.Context(), urlParam(r, "project"), task)
	writeJSON(w, http.StatusOK, task)
}

// addUploadedArtifacts puts the files an agent uploaded for the task (linked by the upload's record) after the artifacts its result names, once each by link: the task's artifacts are what it has, however it got them (#12755).
// The task is only changed in this answer, never stored.
func (h *BoardHandler) addUploadedArtifacts(ctx context.Context, project string, task *board.Task) {
	if task == nil || h.coralDir == "" {
		return
	}
	have := map[string]bool{}
	for _, a := range task.Workflow.Artifacts {
		have[a.URI] = true
	}
	for _, u := range h.taskUploads(ctx, project, task.ID) {
		uri := "coral://artifacts/" + u.ID
		if have[uri] {
			continue
		}
		have[uri] = true
		task.Workflow.Artifacts = append(task.Workflow.Artifacts, board.TaskArtifact{Name: u.Name, URI: uri, MediaType: u.MediaType, Digest: u.Digest})
	}
}

// POST /api/board/{project}/tasks/current
func (h *BoardHandler) ActiveTask(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	var body struct {
		SubscriberID string `json:"subscriber_id"`
	}
	if err := decodeJSON(r, &body); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	attrWho, attrOK := attributedTo(w, r, body.SubscriberID)
	if !attrOK {
		return
	}
	body.SubscriberID = attrWho
	if body.SubscriberID == "" {
		errBadRequest(w, "subscriber_id required")
		return
	}
	task := h.bs.ActiveTaskForSubscriber(r.Context(), project, body.SubscriberID)
	if task == nil {
		errNotFound(w, "no active task")
		return
	}
	writeJSON(w, http.StatusOK, task)
}

// TaskChangesDiff serves the patch captured when a task completed or was skipped.
// GET /api/board/{project}/tasks/{taskID}/changes.diff
func (h *BoardHandler) TaskChangesDiff(w http.ResponseWriter, r *http.Request) {
	if refuseNonOwner(w, r) { // the table's owner route (#19629): through the Hub a task's diff is the computer owner's alone
		return
	}
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	_, data, ok := h.taskDiff(w, r, project, taskID)
	if !ok {
		return
	}
	if cloud.Tunneled(r) {
		data = safeDiff(data) // through Coral Hub: filtered and capped, old diffs too (#3555)
	}
	w.Header().Set("Content-Type", "text/x-diff; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="changes.diff"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

// taskDiff finds a task and reads the patch kept for it (what TaskChangesDiff serves and the review size verdict counts). It answers the error itself and reports false when there is nothing to serve.
func (h *BoardHandler) taskDiff(w http.ResponseWriter, r *http.Request, project string, taskID int64) (*board.Task, []byte, bool) {
	tasks, err := h.bs.ListTasks(r.Context(), project)
	if err != nil {
		errInternalServer(w, err.Error())
		return nil, nil, false
	}
	var found *board.Task
	for i := range tasks {
		if tasks[i].ID == taskID {
			found = &tasks[i]
			break
		}
	}
	if found == nil {
		errNotFound(w, "task not found")
		return nil, nil, false
	}
	if h.coralDir == "" {
		errNotFound(w, "task changes artifact not found")
		return nil, nil, false
	}
	// The diff is kept by board and id. It must have been written after the task was made: a file older than the task is an older task's under a repeated id (#6948). A diff kept by id alone, before the
	// board key, is not read: such a task shows no changes.diff.
	var data []byte
	served := false
	path := h.taskArtifactPath(found.BoardID, taskID)
	if _, serr := os.Stat(path); serr == nil {
		// Judged by the task's own folder, not the file: identical diffs are stored once and every task's changes.diff is a hard link to that object (#3555), so a task whose diff repeats an older one's has a file with the
		// older time. Putting this task's link in its folder is what sets the folder's time, and a folder is never shared.
		if dir, derr := os.Stat(filepath.Dir(path)); derr == nil && !writtenBefore(dir.ModTime(), found.CreatedAt) {
			b, rerr := os.ReadFile(path)
			if rerr != nil && !os.IsNotExist(rerr) {
				errInternalServer(w, rerr.Error())
				return nil, nil, false
			}
			if rerr == nil {
				data, served = b, true
			}
		}
	}
	if !served {
		errNotFound(w, "task changes artifact not found")
		return nil, nil, false
	}
	return found, data, true
}

// TaskLiveCost returns real-time cost for a task by querying proxy_requests
// from claimed_at to now. Works for both in-progress and completed tasks.
// GET /api/board/{project}/tasks/{taskID}/cost
func (h *BoardHandler) TaskLiveCost(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	taskID, err := parseID(chi.URLParam(r, "taskID"))
	if err != nil {
		errBadRequest(w, "invalid task ID")
		return
	}
	cost, err := h.bs.GetTaskLiveCost(r.Context(), project, taskID)
	if errors.Is(err, board.ErrTaskNotFound) {
		errNotFound(w, "task not found") // a missing board or task is a 404, not a server error (#3561)
		return
	}
	if err != nil {
		errInternalServer(w, "could not read the task's cost")
		return
	}
	if cost == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"task_id": taskID,
			"message": "cost tracking unavailable (no session_id or proxy not configured)",
		})
		return
	}
	writeJSON(w, http.StatusOK, cost)
}

// fillPersons sets who made each task and who acted on it last (opaque keys) on a page of tasks, for a person's dashboard: an agent's request gets none (task #25367).
func (h *BoardHandler) fillPersons(r *http.Request, tasks []board.Task) {
	if isAgentCaller(r) {
		return
	}
	if err := h.bs.FillTaskPersons(r.Context(), tasks); err != nil {
		slog.Warn("could not read who made the tasks", "error", err)
	}
}

// fillReleases sets the release label (planned, shipped) on a page of tasks; a failed read leaves the label off and does not fail the list (#25154).
func (h *BoardHandler) fillReleases(ctx context.Context, tasks []board.Task) {
	if err := h.bs.FillTargetReleases(ctx, tasks); err != nil {
		slog.Warn("could not read the release labels of the tasks", "error", err)
	}
}

// listReleaseTasks answers GET .../tasks?release=v2.1.33[&limit=n][&cursor=c]: the board's tasks planned for, or shipped in, a release, newest first, in list fields (no body, no workflow) with the release label (#25154).
func (h *BoardHandler) listReleaseTasks(w http.ResponseWriter, r *http.Request, project, release string) {
	q := r.URL.Query()
	for k := range q {
		switch k {
		case "release", "limit", "cursor":
		default:
			errBadRequest(w, fmt.Sprintf("a release's task read takes release, limit and cursor, not %q", shortKey(k)))
			return
		}
	}
	query, err := board.ParseTaskQuery(board.TaskQueryParams{Board: []string{project}, Release: []string{release}, Limit: q["limit"], Cursor: q["cursor"]})
	if err != nil {
		errBadRequest(w, err.Error())
		return
	}
	tasks, res, err := h.bs.QueryTaskRowsResult(r.Context(), query)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	h.fillReleases(r.Context(), tasks)
	for i := range tasks { // the list's fields only
		tasks[i].Body, tasks[i].CompletionMessage, tasks[i].Workflow = nil, nil, board.TaskWorkflow{}
	}
	out := map[string]any{"tasks": emptyIfNil(tasks)}
	if res.NextCursor != "" {
		out["next_cursor"] = res.NextCursor
	}
	writeJSON(w, http.StatusOK, out)
}
