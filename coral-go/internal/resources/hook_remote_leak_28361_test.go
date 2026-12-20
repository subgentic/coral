package resources

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #28361 (root cause 3): a remote auto: hold whose PostToolUse was missed must NOT
// blindly renew for remoteCap (150m) when no live RunID and no heavy/ssh process exists.
// Past the ~2m startup grace, Sweep must release it instead of renewing.
func TestRemoteAutoHoldWithMissedPostToolUseReleasesAfterStartupGrace(t *testing.T) {
	g := poolRig(t)
	// Agent A holds mac-heavy so Agent B gets mini (WhereRemote).
	refuse, _ := g.h.BeforeRun(t.Context(), "s-a", "s-a", "call-1", heavy)
	require.Empty(t, refuse)

	refuse, run := g.h.BeforeRun(t.Context(), "s-b", "s-b", "call-2", heavy)
	require.Empty(t, refuse)
	require.Contains(t, run, "coral-board heavy run")
	require.Contains(t, holdersOf(g, "heavy"), "Agent B@mini")

	// Within the 2m startup grace (e.g. +1m), the slot stays held while heavy run boots.
	g.add(1 * time.Minute)
	assert.Contains(t, holdersOf(g, "heavy"), "Agent B@mini", "kept during 2m startup grace")

	// Past the 2m startup grace with NO PostToolUse, NO live RunID, and NO heavy/ssh process:
	// Sweep must release the slot rather than renewing for 150m.
	g.add(2 * time.Minute) // t=+3m
	assert.NotContains(t, holdersOf(g, "heavy"), "Agent B@mini", "orphaned remote auto-hold released past startup grace")

	var released HookEvent
	for _, ev := range g.events {
		if ev.Kind == "released" && ev.Agent == "Agent B" {
			released = ev
		}
	}
	assert.Equal(t, "released", released.Kind)
	assert.Equal(t, "run ended", released.Why)
}

func TestRemoteAutoHoldRenewsPastGraceWhileLiveRunOrProcessExists(t *testing.T) {
	t.Run("live RunID keeps remote hold alive past grace and releases on run end", func(t *testing.T) {
		alive := map[int]bool{4242: true}
		g := newHookRig(t, func(o *Options) { o.PidAlive = func(pid int) bool { return alive[pid] } })
		q := g.m.Queue()
		require.NoError(t, q.Remove("mac-heavy"))
		require.NoError(t, q.Define(resourcequeue.Resource{
			Key: "mini", Slots: 1, Machine: "Mini", Where: resourcequeue.WhereRemote,
			Facts: map[string]string{"runner": "yes"}, MaxLease: 10 * time.Minute,
		}))
		require.NoError(t, q.Define(resourcequeue.Resource{
			Key: "heavy", Members: []string{"mini"}, Match: []string{"go test ./..."},
		}))

		refuse, run := g.h.BeforeRun(t.Context(), "s-b", "s-b", "call-2", heavy)
		require.Empty(t, refuse)
		require.Contains(t, run, "coral-board heavy run")

		// heavy run registers its RunID + live PID (no local process entry in g.procs needed).
		_, err := g.m.ClaimRun(context.Background(), "heavy", "Agent B", "heavy run", "run-1", 4242)
		require.NoError(t, err)

		for i := 0; i < 6; i++ { // 30 minutes, past 2m grace and 10m lease
			g.add(5 * time.Minute)
			require.Contains(t, holdersOf(g, "heavy"), "Agent B@mini", "step %d: live RunID keeps remote hold renewed", i)
		}

		// Once the run exits, ReleaseRun frees the slot cleanly even without PostToolUse.
		require.NoError(t, g.m.Queue().ReleaseRun("heavy", "Agent B", "run-1"))
		assert.NotContains(t, holdersOf(g, "heavy"), "Agent B@mini")
	})

	t.Run("live ssh process keeps remote hold alive past grace and releases once process exits", func(t *testing.T) {
		g := poolRig(t)
		require.Empty(t, func() string { r, _ := g.h.BeforeRun(t.Context(), "s-a", "s-a", "call-1", heavy); return r }())
		refuse, run := g.h.BeforeRun(t.Context(), "s-b", "s-b", "call-2", heavy)
		require.Empty(t, refuse)
		require.Contains(t, run, "coral-board heavy run")

		g.mu.Lock()
		g.procs["s-b"] = []string{"ssh mini cd /tmp/run && go test ./..."}
		g.mu.Unlock()

		for i := 0; i < 6; i++ { // 30 minutes
			g.add(5 * time.Minute)
			require.Contains(t, holdersOf(g, "heavy"), "Agent B@mini", "step %d: live ssh process keeps remote hold renewed", i)
		}

		// Process exits (PostToolUse still missed): next sweep frees the slot.
		g.mu.Lock()
		g.procs["s-b"] = nil
		g.mu.Unlock()
		g.add(10 * time.Second)
		assert.NotContains(t, holdersOf(g, "heavy"), "Agent B@mini", "remote hold released once ssh process exits")
	})
}
