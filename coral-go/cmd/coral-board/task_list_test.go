package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes"
)

func captureTaskListStdout(t *testing.T, st *boardState) string {
	t.Helper()
	r, w, err := os.Pipe()
	require.NoError(t, err)
	old := os.Stdout
	os.Stdout = w
	done := make(chan string)
	go func() { b, _ := io.ReadAll(r); done <- string(b) }()
	cmdTaskList(st, false)
	w.Close()
	os.Stdout = old
	return <-done
}

// The table 'task list' printed before pagination, from the full list in its order.
func legacyTaskListOutput(tasks []board.Task) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%-4s %-12s %-9s %-15s %s\n", "ID", "Status", "Priority", "Assignee", "Title")
	for _, task := range tasks {
		status := task.Status
		if task.Workflow.CompletionReview != nil && status == "in_progress" {
			status = "review_requested"
		}
		assignee := "—"
		if task.AssignedTo != nil && *task.AssignedTo != "" {
			assignee = *task.AssignedTo
		}
		fmt.Fprintf(&b, "#%-3.0f %-12s %-9s %-15s %s\n", float64(task.ID), status, task.Priority, assignee, task.Title)
	}
	return b.String()
}

// #3269: the task list endpoint is paged now; 'coral-board task list' still lists every
// task, in the same order and with the same columns, across pages (450 tasks = 3 pages).
func TestTaskList_ListsEveryTaskAcrossPages(t *testing.T) {
	isolateBoardEnv(t)
	ctx := context.Background()
	bs, err := board.NewStoreWithKey(t.TempDir()+"/board.db", "")
	require.NoError(t, err)
	defer bs.Close()
	priorities := []string{"low", "critical", "medium", "high"}
	for i := 0; i < 450; i++ {
		worker := fmt.Sprintf("worker%d", i) // one task in progress per worker
		task, err := bs.CreateTask(ctx, "team", fmt.Sprintf("task %d", i), "body", priorities[i%4], "lead", worker)
		require.NoError(t, err)
		switch i % 5 {
		case 0:
			_, err = bs.ClaimTask(ctx, "team", worker, task.ID)
			require.NoError(t, err)
			_, err = bs.CompleteTask(ctx, "team", task.ID, worker, nil)
		case 1:
			_, err = bs.ClaimTask(ctx, "team", worker, task.ID)
			require.NoError(t, err)
			if i%3 == 0 {
				_, err = bs.SubmitCompletionReview(ctx, "team", task.ID, worker, "check", "success", "a second look", nil)
			}
		}
		require.NoError(t, err)
	}
	full, err := bs.ListTasks(ctx, "team")
	require.NoError(t, err)

	h := routes.NewBoardHandler(bs)
	r := chi.NewRouter()
	pages := 0
	r.Get("/api/board/{project}/tasks", func(w http.ResponseWriter, req *http.Request) {
		pages++
		h.ListTasks(w, req)
	})
	srv := httptest.NewServer(r)
	defer srv.Close()
	serverURL = srv.URL

	got := captureTaskListStdout(t, &boardState{Project: "team"})
	assert.Equal(t, legacyTaskListOutput(full), got)
	assert.Equal(t, 3, pages, "200 + 200 + 50")
	assert.Contains(t, got, "review_requested")
}

// A server from before pagination ignores the parameters and sends every task in full;
// the CLI reads that one answer and stops.
func TestTaskList_OlderServerFullList(t *testing.T) {
	isolateBoardEnv(t)
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		json.NewEncoder(w).Encode(map[string]any{"tasks": []map[string]any{
			{"id": 2, "status": "in_progress", "priority": "low", "assigned_to": "a", "title": "second", "workflow": map[string]any{"completion_review": map[string]any{}}},
			{"id": 1, "status": "pending", "priority": "high", "title": "first", "workflow": map[string]any{}},
		}})
	}))
	defer srv.Close()
	serverURL = srv.URL

	got := captureTaskListStdout(t, &boardState{Project: "team"})
	assert.Equal(t, 1, calls)
	lines := strings.Split(strings.TrimSpace(got), "\n")
	require.Len(t, lines, 3)
	assert.Contains(t, lines[1], "first")
	assert.Contains(t, lines[2], "review_requested")
}

// #22048: a backlog task lists as "backlog" (not pending), with how to claim it by number.
func TestTaskList_ShowsBacklogAndHowToClaimIt(t *testing.T) {
	isolateBoardEnv(t)
	ctx := context.Background()
	bs, err := board.NewStoreWithKey(t.TempDir()+"/board.db", "")
	require.NoError(t, err)
	defer bs.Close()
	later, err := bs.CreateTask(ctx, "team", "for later", "body", "medium", "lead", "worker")
	require.NoError(t, err)
	_, err = bs.SetBacklog(ctx, "team", later.ID)
	require.NoError(t, err)
	_, err = bs.CreateTask(ctx, "team", "do now", "body", "medium", "lead", "worker")
	require.NoError(t, err)

	h := routes.NewBoardHandler(bs)
	r := chi.NewRouter()
	r.Get("/api/board/{project}/tasks", h.ListTasks)
	srv := httptest.NewServer(r)
	defer srv.Close()
	serverURL = srv.URL

	got := captureTaskListStdout(t, &boardState{Project: "team"})
	assert.Regexp(t, `#1\s+backlog\s+medium\s+worker\s+for later`, got)
	assert.Regexp(t, `#2\s+pending\s+medium\s+worker\s+do now`, got)
	assert.Contains(t, got, "task claim N", "how to claim a backlog task")
}

// Task #29400: a parked task lists as "parked" beside the task that is really active, both with the status they keep; a lapsed park or a done task is not parked.
func TestTaskList_ShowsAParkedTaskAsParkedBesideTheActiveOne(t *testing.T) {
	isolateBoardEnv(t)
	past := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	future := time.Now().Add(3 * time.Hour).UTC().Format(time.RFC3339)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"tasks": []map[string]any{
			{"id": 61, "status": "in_progress", "priority": "high", "assigned_to": "Dev", "title": "parked one", "parked_reason": "waiting on the Operator", "workflow": map[string]any{}},
			{"id": 62, "status": "in_progress", "priority": "high", "assigned_to": "Dev", "title": "active one", "workflow": map[string]any{}},
			{"id": 63, "status": "pending", "priority": "low", "assigned_to": "Dev", "title": "until later", "parked_reason": "starts later", "parked_until": future, "workflow": map[string]any{}},
			{"id": 64, "status": "in_progress", "priority": "low", "assigned_to": "Dev", "title": "lapsed", "parked_reason": "was parked", "parked_until": past, "workflow": map[string]any{}},
			{"id": 65, "status": "in_progress", "priority": "low", "assigned_to": "Dev", "title": "server says", "parked": true, "workflow": map[string]any{}},
		}})
	}))
	defer srv.Close()
	serverURL = srv.URL
	got := captureTaskListStdout(t, &boardState{Project: "team"})
	line := map[string]string{}
	for _, l := range strings.Split(got, "\n") {
		for _, id := range []string{"#61", "#62", "#63", "#64", "#65"} {
			if strings.HasPrefix(l, id) {
				line[id] = l
			}
		}
	}
	assert.Contains(t, line["#61"], "parked")
	assert.NotContains(t, line["#61"], "in_progress")
	assert.Contains(t, line["#61"], "Dev", "the owner is still shown")
	assert.Contains(t, line["#62"], "in_progress")
	assert.NotContains(t, line["#62"], "parked")
	assert.Contains(t, line["#63"], "parked")
	assert.Contains(t, line["#63"], "(parked until "+future+")")
	assert.Contains(t, line["#64"], "in_progress", "a park that has ended is not parked")
	assert.Contains(t, line["#65"], "parked", "the server's own word")
}
