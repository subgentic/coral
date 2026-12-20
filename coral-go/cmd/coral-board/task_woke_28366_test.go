package main

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28366: when the server auto-wakes a sleeping assignee on task add / task reassign,
// the CLI prints "  Woke <Name> for Task #<id>." instead of the asleep warning note.
func TestTaskAddAndReassignPrintWokeConfirmation(t *testing.T) {
	serve := func(extra string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			if r.URL.Path == "/api/health" {
				w.Write([]byte(`{"status":"ok","version":"test"}`))
				return
			}
			w.Write([]byte(`{"id":42,"title":"Fix bug","goal_id":1` + extra + `}`))
		}))
	}

	// Auto-woken on task add: prints Woke line, no Note line.
	srv := serve(`,"woke":"Dev A"`)
	res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "task", "add", "Fix bug", "--assignee", "Dev A", "--goal", "1")
	srv.Close()
	require.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, res.stdout, "Created Task #42: Fix bug\n")
	assert.Contains(t, res.stdout, "  Woke Dev A for Task #42.\n")
	assert.NotContains(t, res.stdout, "Note:")

	// Auto-woken on task reassign: prints Woke line, no Note line.
	srv = serve(`,"woke":"Dev A"`)
	res = runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "task", "reassign", "42", "--to", "Dev A")
	srv.Close()
	require.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, res.stdout, "Reassigned Task #42 to Dev A: Fix bug\n")
	assert.Contains(t, res.stdout, "  Woke Dev A for Task #42.\n")
	assert.NotContains(t, res.stdout, "Note:")

	// Not woken (setting off / grant off): preserves existing Note line, no Woke line.
	srv = serve(`,"warning":"Dev A is asleep; the task waits until it wakes."`)
	res = runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "task", "add", "Fix bug", "--assignee", "Dev A", "--goal", "1")
	srv.Close()
	require.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, res.stdout, "  Note: Dev A is asleep; the task waits until it wakes.\n")
	assert.NotContains(t, res.stdout, "Woke ")
}
