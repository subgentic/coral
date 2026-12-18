package queueroutes

import (
	"context"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// #27680: a page that only reads (GET /api/resources, /api/resources/{name}, /api/queues) ran the hook's sweep: a process list (ps) and a lease renewal for each holder.
func TestReadingTheResourcesRunsNoProcessListAndRenewsNothing(t *testing.T) {
	g := newResRig(t)
	require.NoError(t, g.mgr.Queue().Define(resourcequeue.Resource{Key: "mac-heavy", Slots: 1, MaxLease: 24 * time.Hour, Match: []string{"go test ./..."}}))
	var reads atomic.Int64
	var tick atomic.Int64
	start := time.Now()
	g.h.Hook = resources.NewHook(g.mgr, resources.HookOptions{
		Now:      func() time.Time { return start.Add(time.Duration(tick.Add(1)) * 5 * time.Second) }, // every look at the clock is 5 s on: a cached list is always stale
		Agent:    func(context.Context, string) (string, bool) { return "Agent A", true },
		Commands: func(string) []string { reads.Add(1); return []string{"go test ./..."} },
	})
	require.Equal(t, "", g.h.Hook.Before(t.Context(), "s-a", "s-a", "c1", "go test ./..."))
	g.h.Hook.After("s-a", "c1") // the call ended, its work goes on: the hold stays
	st, err := g.mgr.Queue().Status("mac-heavy")
	require.NoError(t, err)
	require.Len(t, st.Holders, 1)
	renews0, lease0, reads0 := st.Holders[0].Renews, st.Holders[0].Lease, reads.Load()

	for i := 0; i < 100; i++ {
		code, _ := g.do("operator", http.MethodGet, "/api/resources", nil)
		require.Equal(t, http.StatusOK, code)
		code, _ = g.do("operator", http.MethodGet, "/api/resources/mac-heavy", nil)
		require.Equal(t, http.StatusOK, code)
	}
	st, _ = g.mgr.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1)
	t.Logf("PROBE 200 GETs: process lists read %d, renewals written %d", reads.Load()-reads0, st.Holders[0].Renews-renews0)
	assert.Equal(t, reads0, reads.Load(), "200 reads ran no process list")
	assert.Equal(t, renews0, st.Holders[0].Renews, "and renewed no holder")
	assert.Equal(t, lease0, st.Holders[0].Lease)
}

// #27814: a claim --wait looking again (poll_entry) ran the full reap: a process list and a renewal per holder, every few seconds for as long as the wait lasted. A first claim still does.
func TestAWaitPollRunsNoProcessListAndRenewsNothing(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "Dev B", "Developer", false)
	require.NoError(t, g.mgr.Queue().Define(resourcequeue.Resource{Key: "mac-heavy", Slots: 1, MaxLease: 24 * time.Hour, Match: []string{"go test ./..."}}))
	var reads atomic.Int64
	var tick atomic.Int64
	start := time.Now()
	g.h.Hook = resources.NewHook(g.mgr, resources.HookOptions{
		Now:      func() time.Time { return start.Add(time.Duration(tick.Add(1)) * 5 * time.Second) },
		Agent:    func(context.Context, string) (string, bool) { return "Agent A", true },
		Commands: func(string) []string { reads.Add(1); return []string{"go test ./..."} },
	})
	require.Equal(t, "", g.h.Hook.Before(t.Context(), "s-a", "s-a", "c1", "go test ./..."))
	g.h.Hook.After("s-a", "c1")
	code, b := g.do("token:Dev B", "POST", "/api/resources/mac-heavy/claim", map[string]any{}) // the first claim: queued behind Agent A
	require.Equal(t, http.StatusAccepted, code)
	bid := b["entry"].(map[string]any)["id"]
	st, err := g.mgr.Queue().Status("mac-heavy")
	require.NoError(t, err)
	require.Len(t, st.Holders, 1)
	renews0, lease0, reads0 := st.Holders[0].Renews, st.Holders[0].Lease, reads.Load()

	for i := 0; i < 100; i++ {
		code, _ = g.do("token:Dev B", "POST", "/api/resources/mac-heavy/claim", map[string]any{"poll_entry": bid})
		require.Equal(t, http.StatusAccepted, code)
	}
	st, _ = g.mgr.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1)
	t.Logf("PROBE 100 wait polls: process lists read %d, renewals written %d", reads.Load()-reads0, st.Holders[0].Renews-renews0)
	assert.Equal(t, reads0, reads.Load(), "100 polls ran no process list")
	assert.Equal(t, renews0, st.Holders[0].Renews, "and renewed no holder")
	assert.Equal(t, lease0, st.Holders[0].Lease)
}
