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
	ok, _ := postEvent(srv.URL, "dev", "PostToolUse", event)
	require.False(t, ok, "the short wait ends before Coral answers")
	short := time.Since(start)

	start = time.Now()
	ok, _ = postEvent(srv.URL, "dev", "Stop", event)
	require.True(t, ok, "a Stop waits for the answer")
	long := time.Since(start)

	// The Stop wait is the whole answer time; the tool call gave up well before it. A tool call that waited like a Stop would take as long as the Stop (or fail the first require).
	require.Less(t, short, long-300*time.Millisecond, "the tool call waited %v, a Stop %v", short, long)
}

// A refused event is not sent (#28932), and a Stop still goes on to ask for the board handoff; a failing command check lets the command run.
func TestARefusedPost(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"refuse":"not an answer"}`))
	}))
	defer srv.Close()
	event := map[string]any{"event_type": "stop"}

	ok, goOn := postEvent(srv.URL, "dev", "Stop", event)
	require.False(t, ok)
	require.True(t, goOn)
	ok, goOn = postEvent(srv.URL, "dev", "PostToolUse", event)
	require.False(t, ok)
	require.False(t, goOn)

	d := map[string]any{"tool_name": "Bash", "tool_use_id": "t1", "tool_input": map[string]any{"command": "ls"}}
	require.Empty(t, recordPendingTool(srv.URL, "dev", "s1", d, "", 0))
}
