package routes

import (
	"net/http"
	"net/http/httptest"
	"runtime"
	"testing"

	"github.com/stretchr/testify/require"
)

// allocsOfAllTeamArtifacts is the bytes one warm request for a page of the cross-team list allocates on the Operator's real-sized data (22,000 artifacts, 1,000 chats on no team), averaged over n requests.
func allocsOfAllTeamArtifacts(t testing.TB, h *BoardHandler, query string, n int) (bytes, mallocs uint64) {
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
		get()
	}
	runtime.ReadMemStats(&after)
	return (after.TotalAlloc - before.TotalAlloc) / uint64(n), (after.Mallocs - before.Mallocs) / uint64(n)
}

// The list the dashboard walks (a page of 50, the facets, the saved tag) must not rebuild what did not change: task #26142 (the live profile showed this route allocating 42% of all bytes, 185 MB/s overall).
func TestHeavyUserAllTeamArtifactsPageAllocations(t *testing.T) {
	_, h, coralDir := heavyServer(t)
	seedHeavyUser(t, h, coralDir)
	// The budgets are above what a request allocates now and below what it did before the task (facets 281 MB, saved 67 MB): a copy of every row put back in the list path fails them.
	budget := map[string]uint64{"waiting-on-you": 1 << 20, "facets": 150 << 20, "saved": 50 << 20}
	for name, q := range heavyQueries {
		b, m := allocsOfAllTeamArtifacts(t, h, q, 5)
		t.Logf("%-16s %d KB and %d allocations per warm request", name, b>>10, m)
		require.LessOrEqual(t, b, budget[name], "%s: %d KB per warm request", name, b>>10)
	}
}
