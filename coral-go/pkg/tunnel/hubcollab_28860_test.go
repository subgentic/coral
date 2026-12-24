package tunnel

import (
	"net/http"
	"testing"
)

// Task #28860: a server collaborator decides a proposal (the goal or task an agent asked for) and saves a board's health setup, as themselves; everything that is the owner's own stays denied.
func TestCollabStampRouteEqualAuthority(t *testing.T) {
	for _, c := range []struct {
		method, path string
		want         bool
	}{
		{http.MethodPost, "/api/board/team/proposals/7/approve", true},
		{http.MethodPost, "/api/board/team/proposals/7/reject", true},
		{http.MethodPut, "/api/board/team/settings", true},
		{http.MethodPost, "/api/board/team/artifacts/3/review", true},
		// still the owner's own
		{http.MethodDelete, "/api/artifacts/" + hex64, false},
		{http.MethodPut, "/api/board/team/orchestrator-grant", false},
		{http.MethodPut, "/api/board/team/working-mode", false},
		{http.MethodPost, "/api/board/team/goals/3/driver", false},
		{http.MethodPut, "/api/board/team/cross-team/settings", false},
		{http.MethodGet, "/api/system/update/check", false},
		{http.MethodPost, "/api/cloud/collab-revoke", false},
	} {
		if got := CollabStampRoute(c.method, c.path); got != c.want {
			t.Errorf("CollabStampRoute(%s %s) = %v, want %v", c.method, c.path, got, c.want)
		}
	}
}

const hex64 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
