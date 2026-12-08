package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// largeTaskBoard answers GET /api/board/team/tasks the way the server pages a board with 3 open tasks and 25,000 done ones (#25053):
// the default list (no status) is the open tasks then the newest done ones, limit at a time; status=all walks every task by id.
// It records each request's query so a test can say how many pages the command read.
func largeTaskBoard(t *testing.T) (*httptest.Server, func() []string) {
	t.Helper()
	const done = 25000
	open := []map[string]any{
		{"id": 25001, "title": "Fix the list", "status": "in_progress", "priority": "high", "assigned_to": "Frontend Dev 6"},
		{"id": 25002, "title": "Measure it", "status": "pending", "priority": "medium"},
		{"id": 25003, "title": "Review it", "status": "review_pending", "priority": "low", "assigned_to": "QA Engineer"},
	}
	doneTask := func(id int) map[string]any {
		return map[string]any{"id": id, "title": fmt.Sprintf("Done %d", id), "status": "completed", "priority": "medium", "assigned_to": "Backend Dev"}
	}
	var mu sync.Mutex
	var queries []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path != "/api/board/team/tasks" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		mu.Lock()
		queries = append(queries, r.URL.RawQuery)
		mu.Unlock()
		q := r.URL.Query()
		limit := 50
		fmt.Sscan(q.Get("limit"), &limit)
		var page []map[string]any
		next := ""
		switch q.Get("status") {
		case "":
			page = append(page, open...) // the open set fits one page
			for id := done; id > done-limit; id-- {
				page = append(page, doneTask(id))
			}
			next = "d1"
		case "all":
			start := 1
			fmt.Sscan(q.Get("cursor"), &start)
			for id := start; id < start+limit && id <= done; id++ {
				page = append(page, doneTask(id))
			}
			if start+limit <= done {
				next = fmt.Sprint(start + limit)
			} else {
				page = append(page, open...)
			}
		default:
			t.Errorf("unexpected status %q", q.Get("status"))
		}
		b, _ := json.Marshal(map[string]any{"tasks": page, "next_cursor": next, "total_open": len(open), "total_completed": done})
		_, _ = w.Write(b)
	}))
	t.Cleanup(srv.Close)
	return srv, func() []string { mu.Lock(); defer mu.Unlock(); return append([]string(nil), queries...) }
}

// The default task list reads one page on a board of 25,000 done tasks, not every page (QA timed ~9 s, task #25044): the open tasks
// and the 20 newest done ones, and a line saying how many done tasks it left out and how to see them all.
func TestTaskListOnALargeBoardReadsOnePage(t *testing.T) {
	srv, queries := largeTaskBoard(t)
	dir := subscribedDataDir(t, srv.URL)
	run := runBoard(t, srv.URL, dir, "task", "list")
	require.Equal(t, 0, run.code, run.stderr)
	assert.Equal(t, 1, len(queries()), "one page")
	for _, q := range queries() {
		assert.NotContains(t, q, "status=all", "the default list never walks every task")
	}
	for _, want := range []string{"Fix the list", "Measure it", "Review it", "Done 25000", "Done 24981"} {
		assert.Contains(t, run.stdout, want)
	}
	assert.NotContains(t, run.stdout, "Done 24980", "20 done tasks at most")
	assert.Contains(t, run.stdout, "24,980 older completed tasks not shown: coral-board task list --all lists every task")
	assert.Less(t, strings.Index(run.stdout, "Review it"), strings.Index(run.stdout, "Done 25000"), "open tasks come first")

	run = runBoard(t, srv.URL, dir, "task", "list", "--json")
	require.Equal(t, 0, run.code, run.stderr)
	var rows []map[string]any
	require.NoError(t, json.Unmarshal([]byte(run.stdout), &rows), run.stdout)
	assert.Len(t, rows, 23, "--json is the same open tasks and 20 newest done ones")
}

// --all still lists every task, as task list always did.
func TestTaskListAllListsEveryTask(t *testing.T) {
	srv, queries := largeTaskBoard(t)
	dir := subscribedDataDir(t, srv.URL)
	run := runBoard(t, srv.URL, dir, "task", "list", "--all", "--json")
	require.Equal(t, 0, run.code, run.stderr)
	var rows []map[string]any
	require.NoError(t, json.Unmarshal([]byte(run.stdout), &rows))
	assert.Len(t, rows, 25003)
	assert.Greater(t, len(queries()), 1)
	run = runBoard(t, srv.URL, dir, "task", "list", "--all")
	require.Equal(t, 0, run.code, run.stderr)
	assert.Contains(t, run.stdout, "Done 1\n")
	assert.NotContains(t, run.stdout, "not shown")
}
