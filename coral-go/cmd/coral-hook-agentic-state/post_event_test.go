package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/hooks"
)

// A tool call that ended is posted without the agent waiting for Coral (the short wait), the Stop event waits for Coral's answer (the long one).
// The two waits are compared with each other, not with a fixed 1.3 s: GitHub's Windows runner took 1.469 s for the short wait (run 46309765766, #22551) because its timers and connects run late, and they run late for the Stop wait too.
func TestPostEventWaitsLessForAToolCallThanForAStop(t *testing.T) {
	const answerAfter = hooks.FastTimeout + 700*time.Millisecond
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(answerAfter)
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	event := map[string]any{"event_type": "tool_use"}

	start := time.Now()
	require.False(t, postEvent(srv.URL, "dev", "PostToolUse", event), "the short wait ends before Coral answers")
	short := time.Since(start)

	start = time.Now()
	require.True(t, postEvent(srv.URL, "dev", "Stop", event), "a Stop waits for the answer")
	long := time.Since(start)

	// The Stop wait is the whole answer time; the tool call gave up well before it. A tool call that waited like a Stop would take as long as the Stop (or fail the first require).
	require.Less(t, short, long-300*time.Millisecond, "the tool call waited %v, a Stop %v", short, long)
}
