package main

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// CLI sprint item f: agents reach for "task show N" and "task view N" first ("Unknown task subcommand: show" cost them a call).
// Both are task detail: the same request and output, the same refusals.
func TestTaskShowAndViewAreTaskDetail(t *testing.T) {
	var mu sync.Mutex
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.Method+" "+r.URL.Path)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":7,"title":"Ship it","status":"pending","body":"do it"}`))
	}))
	defer srv.Close()
	take := func() []string { mu.Lock(); defer mu.Unlock(); p := paths; paths = nil; return p }

	code, want, stderr := runAgent(t, srv.URL, "task", "detail", "7", "--json")
	require.Equal(t, 0, code, stderr)
	wantPaths := take()
	require.NotEmpty(t, wantPaths)
	for _, sub := range []string{"show", "view"} {
		code, out, stderr := runAgent(t, srv.URL, "task", sub, "7", "--json")
		require.Equal(t, 0, code, "%s: %s", sub, stderr)
		assert.Equal(t, want, out, sub)
		assert.Equal(t, wantPaths, take(), "%s: the same request", sub)

		code, _, _ = runAgent(t, srv.URL, "task", sub, "7", "--bogus")
		assert.Equal(t, 2, code, "%s: an unknown option is refused as for detail", sub)
		assert.Empty(t, take(), "%s: nothing is sent", sub)
	}
}
