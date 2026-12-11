package routes

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// The $skill menu through Coral Hub (#19430); it sets the Hub owner's label, which only routes may (task #25656).

// #19430 (the Operator: yes for 2.1.0): through Coral Hub the OWNER of the computer, and only the owner, searches the skills and attaches one to a running agent, as the person at the dashboard does. A guest,
// a request with a forged tunnel stamp, an agent's token riding the tunnel and a Hub request with no owner stamp get a 403 and attach nothing.
func TestThroughTheHubOnlyTheOwnerMaySearchOrAttachSkills(t *testing.T) {
	e := newSkillsEnv(t)
	e.liveAgent("sid-a")
	sk := e.approved("release-notes", "Writes release notes.", 1)
	oldLabel := routekit.HubOwnerLabel
	const owner, guest = "hub-user-0000beef", "hub-user-1234abcd"
	routekit.HubOwnerLabel = func(context.Context) (string, error) { return owner, nil }
	t.Cleanup(func() { routekit.HubOwnerLabel = oldLabel })
	hub := func(method, path string, hdr map[string]string, agentToken bool) int {
		req := httptest.NewRequest(method, path, strings.NewReader(attachBody(sk.ID)))
		req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub))
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		if agentToken {
			req = req.WithContext(context.WithValue(req.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-a", SessionName: "claude-sid-a"}))
		}
		rec := httptest.NewRecorder()
		e.router.ServeHTTP(rec, req)
		return rec.Code
	}
	ownerHdr := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubUserHeader: owner, tunnel.HubRoleHeader: tunnel.HubRoleOwner}
	guestHdr := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubUserHeader: guest}
	forged := map[string]string{tunnel.ViaHeader: "1", tunnel.HubUserHeader: owner, tunnel.HubRoleHeader: tunnel.HubRoleOwner}
	calls := [][2]string{{"POST", e.attachPath("sid-a")}, {"GET", "/api/skills/search?q=release"}}
	for _, c := range calls {
		what := c[0] + " " + c[1]
		assert.Equal(t, 403, hub(c[0], c[1], guestHdr, false), "a Hub guest: "+what)
		assert.Equal(t, 403, hub(c[0], c[1], forged, false), "a forged tunnel stamp: "+what)
		assert.Equal(t, 403, hub(c[0], c[1], map[string]string{tunnel.ViaHeader: cloud.ViaSecret()}, false), "no owner stamp: "+what)
		assert.Equal(t, 403, hub(c[0], c[1], ownerHdr, true), "an agent's token on the owner's tunnel: "+what)
	}
	have, _ := e.ss.AttachedSkills(context.Background(), "sid-a")
	assert.Empty(t, have, "none of those attached anything")
	assert.Equal(t, 200, hub("GET", "/api/skills/search?q=release", ownerHdr, false), "the owner searches")
	assert.Equal(t, 200, hub("POST", e.attachPath("sid-a"), ownerHdr, false), "the owner attaches")
	have, _ = e.ss.AttachedSkills(context.Background(), "sid-a")
	assert.Len(t, have, 1, "and it is attached")
}
