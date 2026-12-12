package routes

import (
	"net/http"
	"net/http/httptest"
	"runtime"
	"testing"

	"github.com/stretchr/testify/require"
)

// allocsOfAllTeamArtifacts is the bytes one warm request for a page of the cross-team list allocates on the Operator's real-sized data (22,000 artifacts, 1,000 chats on no team), averaged over n requests.
func allocsOfAllTeamArtifacts(t testing.TB, h *BoardHandler, query string, n int, beforeEach func()) (bytes, mallocs uint64) {
	t.Helper()
	get := func() {
		req := httptest.NewRequest(http.MethodGet, "/api/team-artifacts?"+query, nil)
		rec := httptest.NewRecorder()
		h.ListAllTeamArtifacts(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	}
	get() // the first request builds what the next ones read
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	for range n {
		if beforeEach != nil {
			beforeEach()
		}
		get()
	}
	runtime.ReadMemStats(&after)
	return (after.TotalAlloc - before.TotalAlloc) / uint64(n), (after.Mallocs - before.Mallocs) / uint64(n)
}

// The list the dashboard walks (a page of 50, the facets, the saved tag) must not rebuild what did not change: task #26142 (the live profile showed this route allocating 42% of all bytes, 185 MB/s overall), task #26161.
func TestHeavyUserAllTeamArtifactsPageAllocations(t *testing.T) {
	_, h, coralDir := heavyServer(t)
	seedHeavyUser(t, h, coralDir)
	// A poll that nothing changed is answered from the page kept for the revision: the budget is the page's own encoding, not a walk.
	for name, q := range heavyQueries {
		b, m := allocsOfAllTeamArtifacts(t, h, q, 5, nil)
		t.Logf("%-16s kept: %d KB and %d allocations per request", name, b>>10, m)
		require.LessOrEqual(t, b, uint64(5<<20), "%s: %d KB for a poll nothing changed", name, b>>10)
	}
	dropKept := func() { h.countCache.mu.Lock(); h.countCache.entries = nil; h.countCache.mu.Unlock() }
	// A request that is built (no page kept for it; the teams' own rows are kept, as before): the budgets are above what a build allocates and below what it did before task #26142 (facets 281 MB, saved 67 MB): a copy of every row put back fails them.
	built := map[string]uint64{"waiting-on-you": 50 << 20, "facets": 150 << 20, "saved": 50 << 20}
	for name, q := range heavyQueries {
		b, m := allocsOfAllTeamArtifacts(t, h, q, 5, dropKept)
		t.Logf("%-16s built: %d KB and %d allocations per request", name, b>>10, m)
		require.LessOrEqual(t, b, built[name], "%s: %d KB for a build", name, b>>10)
	}
}
