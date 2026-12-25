package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29395 (Hub #29389 Slice E): the agent and team controls a server collaborator could already use at their tier are stamped, so the Activity row names collab:<id>. Attribution only: each route keeps
// the tier it had at v2.2.6, an owner route's mode is OwnerSees (the machine refuses nobody), and a stream that is no collaborator's is never stamped.
var collabActionRoutes = []struct {
	method, pattern string
	tier            Tier
}{
	{"POST", "/api/sessions/live/{name}/keys", TierInteract},
	{"POST", "/api/sessions/live/{name}/auto-accept/disable", TierInteract},
	{"POST", "/api/sessions/live/{id}/archive", TierInteract},
	{"POST", "/api/sessions/live/{id}/unarchive", TierInteract},
	{"PUT", "/api/sessions/live/{name}/display-name", TierInteract},
	{"PUT", "/api/sessions/live/{name}/icon", TierInteract},
	{"POST", "/api/sessions/live/{name}/auto-accept/enable", TierLaunch},
	{"POST", "/api/sessions/live/{name}/resume", TierLaunch},
	{"POST", "/api/sessions/live/{name}/restart", TierLaunch},
	{"POST", "/api/sessions/live/{name}/model", TierLaunch},
	{"POST", "/api/sessions/live/{id}/wake", TierLaunch},
	{"POST", "/api/sessions/live/team/{board}/wake", TierLaunch},
	{"POST", "/api/sessions/live/wake-all", TierLaunch},
	{"POST", "/api/board/{project}/resume", TierLaunch},
	{"POST", "/api/sessions/live/{id}/sleep", TierLaunch},
	{"POST", "/api/sessions/live/team/{board}/sleep", TierLaunch},
	{"POST", "/api/sessions/live/sleep-all", TierLaunch},
	{"POST", "/api/board/{project}/pause", TierLaunch},
	{"POST", "/api/board/{project}/archive", TierLaunch},
	{"DELETE", "/api/board/{project}/archive", TierLaunch},
}

func TestACollaboratorIsStampedOnTheAgentControlsAndNothingWiderIsOpened(t *testing.T) {
	collab := Header{ServerCollabID: "hub-uid-0123456789abcdef0123456789abcdef", CollabEpoch: "3", HubUser: "hub-user-1234abcd"}
	for _, c := range collabActionRoutes {
		key, path := c.method+" "+c.pattern, samplePath(c.pattern)
		pattern, tier, ok := RuleFor(c.method, path)
		require.True(t, ok, key)
		assert.Equal(t, c.pattern, pattern, key)
		assert.Equal(t, c.tier, tier, key+": the tier is what it was at v2.2.6; a stamp lifts nothing")
		_, mode := OwnerRoute(c.method, path)
		assert.Equal(t, OwnerSees, mode, key+": the handler decides and the machine refuses nobody")
		assert.False(t, mode.Refuses(), key)
		assert.True(t, CollabStampRoute(c.method, path), key+": stamped")
		out := http.Header{}
		stampCollab(out, collab, c.method, path)
		assert.Equal(t, collab.ServerCollabID, out.Get(HubServerCollabHeader), key)
		assert.Equal(t, "3", out.Get(HubCollabEpochHeader), key)
		out = http.Header{}
		stampCollab(out, Header{HubUser: "hub-user-9999ffff"}, c.method, path)
		assert.Empty(t, out.Get(HubServerCollabHeader), key+": an ordinary Hub guest is not stamped")
		out = http.Header{}
		stampCollab(out, Header{HubUser: "hub-user-9999ffff"}, c.method, path+"/x")
		assert.Empty(t, out.Get(HubServerCollabHeader), key+": a longer path is another route")
	}
}

// The routes of the same families that are NOT in the list stay as they were: still no collaborator stamp where they had none (sleep-gone, attach, reset, refresh-hooks, name-color).
func TestTheNeighboursOfTheStampedControlsAreNotStamped(t *testing.T) {
	for _, c := range []struct{ m, p string }{
		{"POST", "/api/sessions/live/sleep-gone"}, {"POST", "/api/sessions/live/a/attach"}, {"POST", "/api/sessions/live/team/b/reset"},
		{"POST", "/api/sessions/live/a/refresh-hooks"}, {"PUT", "/api/sessions/live/a/name-color"}, {"POST", "/api/auto-accept/disable-all"}, {"POST", "/api/sessions/live/a/resize"},
	} {
		assert.False(t, CollabStampRoute(c.m, c.p), c.m+" "+c.p)
	}
}
