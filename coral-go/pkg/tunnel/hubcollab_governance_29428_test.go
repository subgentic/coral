package tunnel

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29428, "server_collab_governance/1": the connector's side of a collaborator's goal rules and lifecycle log.

func TestTheGovernanceCapabilityIsAdvertisedByItsName(t *testing.T) {
	assert.Equal(t, "server_collab_governance/1", CapServerCollabGovernance)
}

// What the capability stamps (the settings save, already stamped since #28860, and the lifecycle log read, new), at the levels they always had, and what stays the owner's own with everything on.
func TestGovernanceStampsTwoRoutesAndNothingOfTheOwnersOwn(t *testing.T) {
	for _, c := range []struct{ m, p string }{{"PUT", "/api/board/b/settings"}, {"GET", "/api/board/b/lifecycle-log"}, {"GET", "/api/board/b/guide-roster"}, {"PUT", "/api/board/b/guide-roster"}} { // the roster: task #29451
		assert.True(t, CollabStampRoute(c.m, c.p), c.m+" "+c.p)
		assert.Equal(t, TierLaunch, Classify(c.m, c.p, ""), c.m+" "+c.p+": Launch, as for the owner")
		_, mode := OwnerRoute(c.m, c.p)
		assert.Equal(t, OwnerRefuse, mode, c.m+" "+c.p+": still an owner route that refuses everyone else")
		for mode, name := range map[Mode]string{TierView: "view", TierInteract: "interact", TierLaunch: "launch"} {
			mode := mode
			allow := AllowRequest(func() Mode { return mode })
			assert.Equal(t, mode >= TierLaunch, allow(c.m, c.p, ""), c.m+" "+c.p+" on a "+name+" computer")
		}
	}
	for _, c := range []struct{ m, p string }{
		{"POST", "/api/board/b/cross-team/enable"}, {"POST", "/api/board/b/cross-team/disable"}, {"POST", "/api/board/b/cross-team/files/enable"}, {"POST", "/api/board/b/cross-team/files/disable"},
		{"GET", "/api/board/b/orchestrator-grant"}, {"PUT", "/api/board/b/orchestrator-grant"},
		{"POST", "/api/sessions/live/a/keep-full-access"}, {"PUT", "/api/artifacts/" + hex64Sample + "/private"}, {"GET", "/api/artifacts/" + hex64Sample + "/private"}, {"PUT", "/api/artifacts/" + hex64Sample + "/comments/lock"},
		{"PUT", "/api/board/b/working-mode/presets/p"}, {"POST", "/api/board/b/working-mode/presets/p/reset"},
	} {
		assert.False(t, CollabStampRoute(c.m, c.p), c.m+" "+c.p)
	}
}

const hex64Sample = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

// Over a real tunnel: a collaborator at Launch reaches both routes with their stamp; below Launch, with a stale epoch, or after a revoke in the middle of their work, the request never
// reaches the computer; an ordinary Hub guest at Launch reaches it with no stamp (and the handler refuses them).
func TestACollaboratorsGovernanceRequestsNeedLaunchAndALiveEpoch(t *testing.T) {
	sess, _, got, mu := collabHub(t, true)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	collab := func(tier, epoch string) context.Context {
		return WithHubUser(WithHubCollab(WithHubTier(ctx, tier), HubCollab{ID: collabA, Epoch: epoch}), "hub-user-1234abcd")
	}
	svc := WithHubService(ctx, HubAsker{Board: "hub-collab"})
	st, err := rt(svc, sess, http.MethodPost, CollabSyncPath, `{"floors":{"`+collabA+`":"3"}}`)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, st)
	seen := func() []http.Header {
		mu.Lock()
		defer mu.Unlock()
		return append([]http.Header(nil), *got...)
	}
	routes := []struct{ m, p, body string }{{"PUT", "/api/board/b/settings", `{"require_goal":true}`}, {"GET", "/api/board/b/lifecycle-log", ""},
		{"GET", "/api/board/b/guide-roster", ""}, {"PUT", "/api/board/b/guide-roster", `{"roster":{}}`}}
	refused := func(c context.Context, why string) {
		t.Helper()
		before := len(seen())
		for _, r := range routes {
			st, err := rt(c, sess, r.m, r.p, r.body)
			if err == nil {
				assert.GreaterOrEqual(t, st, 400, why+": "+r.m+" "+r.p)
			}
		}
		assert.Len(t, seen(), before, why+": the computer is never reached")
	}

	refused(collab("interact", "3"), "a collaborator below Launch")
	refused(collab("view", "3"), "a collaborator at View")
	refused(collab("launch", "2"), "a stale epoch")

	for _, r := range routes {
		st, err := rt(collab("launch", "3"), sess, r.m, r.p, r.body)
		require.NoError(t, err, r.p)
		require.Equal(t, 200, st, r.p)
	}
	hs := seen()
	require.Len(t, hs, len(routes))
	for _, h := range hs {
		assert.Equal(t, []string{collabA}, h.Values(HubServerCollabHeader))
		assert.Equal(t, []string{"3"}, h.Values(HubCollabEpochHeader))
		assert.Empty(t, h.Values(HubRoleHeader), "a collaborator is never stamped as the owner")
	}

	// an ordinary Hub guest at Launch: no stamp, so the handler answers 403 owner_only
	guest := WithHubUser(WithHubTier(ctx, "launch"), "hub-user-9999ffff")
	for _, r := range routes {
		_, err := rt(guest, sess, r.m, r.p, r.body)
		require.NoError(t, err, r.p)
	}
	hs = seen()
	require.Len(t, hs, 2*len(routes))
	for _, h := range hs[len(routes):] {
		assert.Empty(t, h.Values(HubServerCollabHeader))
		assert.Empty(t, h.Values(HubCollabEpochHeader))
		assert.Empty(t, h.Values(HubRoleHeader))
	}

	// revoked in the middle of their work: the next request of the same epoch is refused; the re-invite works at once
	st, err = rt(svc, sess, http.MethodPost, CollabRevokePath, `{"hub_server_collab":"`+collabA+`","min_epoch":"4"}`)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, st)
	refused(collab("launch", "3"), "a revoked collaborator")
	st, err = rt(collab("launch", "4"), sess, "PUT", "/api/board/b/settings", `{"require_goal":false}`)
	require.NoError(t, err)
	assert.Equal(t, 200, st)
	hs = seen()
	require.Len(t, hs, 2*len(routes)+1)
	assert.Equal(t, []string{"4"}, hs[2*len(routes)].Values(HubCollabEpochHeader))
}
