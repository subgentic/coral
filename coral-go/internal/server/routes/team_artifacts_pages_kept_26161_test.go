package routes

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26161: a page of the cross-team list is kept for the revision and allCountTTL, and only that long: past it, the next ask walks again.
func TestAllTeamArtifactsKeptPageEndsWithItsTTL(t *testing.T) {
	srv, h := allTeamArtifactsServer(t)
	twoTeamsFourResults(t, h)
	now := time.Now()
	h.itemsCache.now = func() time.Time { return now }
	builds := 0
	old := teamItemsBuildHook
	teamItemsBuildHook = func() { builds++ }
	t.Cleanup(func() { teamItemsBuildHook = old })
	drop := func() { h.itemsCache.mu.Lock(); h.itemsCache.entries = nil; h.itemsCache.mu.Unlock() }

	getAllTeamArtifacts(t, srv, "?limit=50&versions=newest", http.StatusOK)
	walked := builds
	drop()
	getAllTeamArtifacts(t, srv, "?limit=50&versions=newest", http.StatusOK)
	require.Equal(t, walked, builds, "within the TTL the page is kept")

	now = now.Add(allCountTTL + time.Second) // what does not move the revision shows after the TTL
	drop()
	getAllTeamArtifacts(t, srv, "?limit=50&versions=newest", http.StatusOK)
	assert.Greater(t, builds, walked, "past the TTL the page is built again, never handed out stale")
}

// Task #26161: an upload, a star and a delete each move the revision the kept pages are keyed by, so none of them is answered from a page kept before it.
func TestArtifactWritesMoveTheRevisionKeptPagesAreKeyedBy(t *testing.T) {
	rig := newPruneRig(t)
	id := rig.object("kept page", "s1", time.Hour)
	dash := map[string]string{testDashboardHeader: "1"}
	do := func(method, path string) int {
		req, err := http.NewRequest(method, rig.srv.URL+path, nil)
		require.NoError(t, err)
		for k, v := range dash {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		resp.Body.Close()
		return resp.StatusCode
	}
	rev := rig.bs.ArtifactsRevision("")
	moved := func(what string) {
		t.Helper()
		next := rig.bs.ArtifactsRevision("")
		assert.NotEqual(t, rev, next, "%s moves the revision", what)
		rev = next
	}
	rig.bs.NoteArtifactsChanged("") // an upload by an agent on no team notes its board key: the empty one
	moved("an upload")
	require.Equal(t, http.StatusOK, do(http.MethodPut, "/api/artifacts/"+id+"/star"))
	moved("a star")
	require.Equal(t, http.StatusOK, do(http.MethodDelete, "/api/artifacts/"+id+"/star"))
	moved("an unstar")
	code := do(http.MethodDelete, "/api/artifacts/"+id)
	require.Less(t, code, 300, "the delete is accepted")
	moved("a delete")
}
