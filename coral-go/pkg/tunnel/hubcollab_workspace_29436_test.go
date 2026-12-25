package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #29436: "server_collab_workspace/1" adds no route and widens no tier. A launch stays a Launch route, so a computer in a lower mode and a grantee below Launch are refused as before; the owner's table
// entry is unchanged; the routes that would break a host trust boundary stay out of the collaborator's reach.
func TestServerCollabWorkspaceV1AddsNoRouteAndNoTier(t *testing.T) {
	assert.Equal(t, "server_collab_workspace/1", CapServerCollabWorkspace)
	for _, p := range []string{"/api/sessions/launch", "/api/sessions/launch-team"} {
		pattern, mode := OwnerRoute(http.MethodPost, p)
		assert.Equal(t, OwnerSees, mode, p)
		assert.True(t, CollabStampRoute(http.MethodPost, p), p+": the collaborator is stamped, so the handler can name them")
		assert.Equal(t, TierLaunch, Classify(http.MethodPost, p, ""), pattern)
		for mode, name := range map[Mode]string{TierView: "view", TierInteract: "interact"} {
			mode := mode
			allow := AllowRequest(func() Mode { return mode })
			assert.False(t, allow(http.MethodPost, p, ""), p+": a "+name+" computer refuses it, collaborator or not")
		}
		assert.True(t, AllowRequest(func() Mode { return TierLaunch })(http.MethodPost, p, ""))
	}
	for _, c := range []struct{ method, path string }{
		{http.MethodPost, "/api/sessions/live/a/keep-full-access"},
		{http.MethodPost, "/api/worktrees/remove"},
		{http.MethodPatch, "/api/board/t1"},
		{http.MethodPost, "/api/sessions/live/a/trust-preview"},
	} {
		assert.False(t, CollabStampRoute(c.method, c.path), c.method+" "+c.path+": not a collaborator's, with the capability or without")
	}
}
