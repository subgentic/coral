package routes

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #28361 (root cause 4): when a stop hook was missed and a new user prompt starts
// (prompt_submit), notePendingToolEvent must notify resourceHook.TurnEnded so stale toolUseID
// entries in ah.calls are cleared instead of renewing orphaned holds.
func TestPromptSubmitNotifiesResourceHookTurnEnded(t *testing.T) {
	now := time.Date(2026, 12, 20, 17, 0, 0, 0, time.UTC)
	alive := map[int]bool{}
	mgr, err := resources.Open(resources.Options{
		Now:      func() time.Time { return now },
		AgeStep:  -1,
		PidAlive: func(pid int) bool { return alive[pid] },
	})
	require.NoError(t, err)
	t.Cleanup(mgr.Close)
	require.NoError(t, mgr.Queue().Define(resourcequeue.Resource{
		Key: "epoch-go", Slots: 1, Machine: "epoch", Where: resourcequeue.WhereRemote,
		Facts: map[string]string{resourcequeue.RunnerFact: "yes"}, MaxLease: 10 * time.Minute,
	}))
	require.NoError(t, mgr.Queue().Define(resourcequeue.Resource{
		Key: "go-pool", Members: []string{"epoch-go"}, Match: []string{"go test ./..."},
	}))

	hook := resources.NewHook(mgr, resources.HookOptions{
		Now:      func() time.Time { return now },
		Agent:    func(_ context.Context, s string) (string, bool) { return "Dev A", s == "claude-sid-a" },
		Commands: func(string) []string { return nil },
	})
	h := &SessionsHandler{}
	h.SetResourceHook(hook)

	holders := func() int {
		st, err := mgr.Queue().Status("go-pool")
		require.NoError(t, err)
		return len(st.Holders)
	}

	// Case 1: Orphaned auto-hold (PostToolUse and stop both missed) is released on prompt_submit.
	refuse, run := hook.BeforeRun(context.Background(), "sid-a", "claude-sid-a", "call-1", "go test ./...")
	require.Empty(t, refuse)
	require.Contains(t, run, "coral-board heavy run")
	require.Equal(t, 1, holders())

	h.notePendingToolEvent("sid-a", "prompt_submit", "")
	assert.Equal(t, 0, holders(), "prompt_submit clears orphaned auto-hold via TurnEnded")

	// Case 2: If a live run is genuinely still running in the background across prompts,
	// prompt_submit clears ah.calls but leaves the slot held for the live run.
	refuse, run = hook.BeforeRun(context.Background(), "sid-a", "claude-sid-a", "call-2", "go test ./...")
	require.Empty(t, refuse)
	require.Contains(t, run, "coral-board heavy run")
	alive[4242] = true
	_, err = mgr.ClaimRun(context.Background(), "go-pool", "Dev A", "heavy run", "run-live", 4242)
	require.NoError(t, err)
	require.Equal(t, 1, holders())

	h.notePendingToolEvent("sid-a", "prompt_submit", "")
	assert.Equal(t, 1, holders(), "slot stays held when a live run stands on the entry")
}
