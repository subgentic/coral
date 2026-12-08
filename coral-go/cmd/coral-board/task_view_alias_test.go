package main

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// CLI sprint item f: agents reach for "task view N" first. It is task detail: the same request, the same options, the same refusals.
// (task show N stays a person's view of the task, #285.)
func TestTaskViewIsTaskDetail(t *testing.T) {
	for _, args := range [][]string{{"4"}, {"4", "--json"}, {"4", "--version", "2"}, {"4", "--rules"}} {
		detail, view := newRecordingServer(t), newRecordingServer(t)
		rd := runBoard(t, detail.URL, subscribedDataDir(t, detail.URL), append([]string{"task", "detail"}, args...)...)
		rv := runBoard(t, view.URL, subscribedDataDir(t, view.URL), append([]string{"task", "view"}, args...)...)
		require.Equal(t, rd.code, rv.code, "%v: %s | %s", args, rd.stderr, rv.stderr)
		assert.Equal(t, rd.stdout, rv.stdout, "%v", args)
		assert.Equal(t, detail.requests(), view.requests(), "%v: the same request", args)
		assert.NotEmpty(t, view.requests(), "%v", args)
	}
	for _, args := range [][]string{{"task", "view", "4", "--bogus"}, {"task", "view", "4", "5"}} {
		srv := newRecordingServer(t)
		res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), args...)
		assert.Equal(t, 2, res.code, "%v: %s", args, res.stderr)
		assert.Empty(t, srv.requests(), "%v", args)
	}
	res := runBoard(t, "http://127.0.0.1:1", t.TempDir(), "task", "view", "--help")
	assert.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, res.stdout, "The same as task detail")
}
