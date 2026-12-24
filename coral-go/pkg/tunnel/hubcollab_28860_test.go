package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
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

// Task #28860 (Security's condition): a revoke ends the collaborator's open streams and refuses every later one, so an approval they clicked before the revoke fails at the moment it is applied, not
// when it was clicked; another collaborator is untouched.
func TestARevokedCollaboratorsApprovalFailsWhenItIsApplied(t *testing.T) {
	var c collabState
	c.applySync(map[string]uint64{collabA: 1})
	ended := 0
	rel, err := c.admit(collabA, 1, func() { ended++ }) // the stream carrying the collaborator's approval
	require.NoError(t, err)
	defer rel()
	otherEnded := 0
	_, err = c.admit(collabB, 1, func() { otherEnded++ })
	require.NoError(t, err)
	c.applyRevoke(collabA, 2) // the owner revokes before the request is applied
	assert.Equal(t, 1, ended, "the open stream is ended")
	_, err = c.admit(collabA, 1, func() {})
	assert.ErrorIs(t, err, ErrCollabStale, "a retry of the same approval is refused")
	assert.Zero(t, otherEnded)
}
