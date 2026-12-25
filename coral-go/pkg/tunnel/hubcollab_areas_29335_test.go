package tunnel

import (
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29335 (Hub #28858): "server_collab_areas/1" is exactly this list. A route added to it, or taken from it, fails here; a widening needs its own capability.
var collabAreasV1 = map[string][]string{
	CollabAreaAnalytics: {"GET /api/analytics/activity", "GET /api/analytics/efficiency", "GET /api/analytics/inbox-vs-chat", "GET /api/analytics/resource-queue", "GET /api/analytics/tasks"},
	CollabAreaResources: {"GET /api/resources", "GET /api/resources/history", "GET /api/resources/{name}", "GET /api/resource-spread"},
	CollabAreaQueues: {"GET /api/queues", "GET /api/queues/templates", "GET /api/queues/{name}", "GET /api/task-pools", "GET /api/spend-queues", "GET /api/spend-queues/{name}",
		"GET /api/merges", "GET /api/merges/queues", "GET /api/merges/queues/{id}"},
	CollabAreaAutomations: {"GET /api/scheduled/jobs", "GET /api/scheduled/jobs/{id}", "GET /api/scheduled/jobs/{id}/runs", "GET /api/scheduled/runs/recent", "GET /api/automations/runs",
		"GET /api/workflows", "GET /api/workflows/runs/recent", "GET /api/workflows/by-name/{name}", "GET /api/workflows/{id}", "GET /api/workflows/{id}/runs", "GET /api/workflows/runs/{id}",
		"POST /api/scheduled/validate-cron", "POST /api/workflows/{id}/trigger", "POST /api/workflows/by-name/{name}/trigger", "POST /api/workflows/runs/{id}/kill"},
}

// samplePath is a concrete path of a table pattern.
func samplePath(pattern string) string {
	segs := strings.Split(pattern, "/")
	for i, s := range segs {
		if strings.HasPrefix(s, "{") {
			segs[i] = "7"
		}
	}
	return strings.Join(segs, "/")
}

func TestServerCollabAreasV1IsExactlyItsList(t *testing.T) {
	assert.Equal(t, "server_collab_areas/1", CapServerCollabAreas)
	want := map[string]string{}
	for area, keys := range collabAreasV1 {
		for _, k := range keys {
			want[k] = area
		}
	}
	require.Len(t, want, 33)
	assert.Equal(t, want, collabAreaRoutes, "the allow list of the capability changed: a widening is a new capability, never a change of /1")
	listed := CollabAreaRoutes()
	require.Len(t, listed, len(want), "every route of the list is an owner route of the table (a name that matches no row would be a route nobody is stamped on)")
	collab := Header{ServerCollabID: "hub-uid-0123456789abcdef0123456789abcdef", CollabEpoch: "3", HubUser: "hub-user-1234abcd"}
	for _, r := range listed {
		key, path := r.Method+" "+r.Pattern, samplePath(r.Pattern)
		assert.Equal(t, want[key], r.Area, key)
		assert.Equal(t, r.Area, CollabArea(r.Method, path), key+": the machine finds the area of a concrete request")
		assert.True(t, CollabStampRoute(r.Method, path), key+": stamped")
		out := http.Header{}
		stampCollab(out, collab, r.Method, path)
		assert.Equal(t, collab.ServerCollabID, out.Get(HubServerCollabHeader), key)
		assert.Equal(t, "3", out.Get(HubCollabEpochHeader), key)
		out = http.Header{}
		stampCollab(out, Header{HubUser: "hub-user-9999ffff"}, r.Method, path)
		assert.Empty(t, out.Get(HubServerCollabHeader), key+": a stream that is no collaborator's gets no stamp")
	}
	assert.Contains(t, CollabAreas(), CollabAreaAnalytics)
	assert.Len(t, CollabAreas(), 4)
}

// The tiers are what they were at v2.2.4: a stamp never lifts a route above the computer's mode, which the connector applies by Classify before anything is stamped (Security's S6).
func TestTheCollabAreaRoutesKeepTheirTiers(t *testing.T) {
	for _, r := range CollabAreaRoutes() {
		key, path := r.Method+" "+r.Pattern, samplePath(r.Pattern)
		want := TierView
		switch {
		case r.Area == CollabAreaAnalytics:
			want = TierLaunch
		case strings.HasSuffix(r.Pattern, "/trigger"):
			want = TierLaunch
		case strings.HasPrefix(r.Pattern, "/api/workflows"):
			want = TierInteract
		}
		assert.Equal(t, want, Classify(r.Method, path, ""), key)
		for mode, name := range map[Mode]string{TierView: "view", TierInteract: "interact", TierLaunch: "launch"} {
			mode := mode
			allow := AllowRequest(func() Mode { return mode })
			assert.Equal(t, want <= mode, allow(r.Method, path, ""), key+": a "+name+" computer serves it only at its tier, collaborator or not")
		}
	}
}

// The three workflow actions are owner routes only so that the stamp arrives: the machine refuses nobody there (OwnerSees), so a Launch or Interact grantee acts as at v2.2.4.
func TestTheWorkflowActionsAreOwnerSeesAndRefuseNobody(t *testing.T) {
	for _, p := range []string{"/api/workflows/7/trigger", "/api/workflows/by-name/nightly/trigger", "/api/workflows/runs/9/kill"} {
		_, mode := OwnerRoute(http.MethodPost, p)
		assert.Equal(t, OwnerSees, mode, p)
		assert.False(t, mode.Refuses(), p)
		assert.False(t, mode.RefusesLocal(), p)
	}
}

// What stays closed to a collaborator in these four areas: the cost of each task (S2), the Operator's own marks and record (S7), the reads the owner cannot make through the Hub either, and every
// write but the three workflow actions.
func TestACollaboratorIsNotStampedOnTheRestOfTheFourAreas(t *testing.T) {
	for _, c := range []struct{ m, p string }{
		{"GET", "/api/analytics/task-costs"}, {"GET", "/api/analytics/limit-waits"}, {"GET", "/api/analytics/outside-calls"}, {"GET", "/api/analytics/waste"},
		{"POST", "/api/workflows/runs/9/seen"}, {"POST", "/api/scheduled/runs/9/seen"}, {"GET", "/api/activity"},
		{"GET", "/api/workflows/runs/9/steps/0/files/out.txt"},
		{"POST", "/api/workflows"}, {"PUT", "/api/workflows/7"}, {"DELETE", "/api/workflows/7"},
		{"POST", "/api/scheduled/jobs"}, {"PUT", "/api/scheduled/jobs/7"}, {"DELETE", "/api/scheduled/jobs/7"}, {"POST", "/api/scheduled/jobs/7/toggle"}, {"POST", "/api/scheduled/jobs/7/run"},
		{"PUT", "/api/resources/mini"}, {"DELETE", "/api/resources/mini"}, {"POST", "/api/resources/mini/claim"}, {"POST", "/api/resources/mini/release"}, {"POST", "/api/resources/mini/unhealthy"},
		{"GET", "/api/resource-policy"}, {"PUT", "/api/resource-policy"}, {"GET", "/api/resource-settings"}, {"PUT", "/api/resource-settings"},
		{"PUT", "/api/queues/mini"}, {"PUT", "/api/spend-queues/x"}, {"DELETE", "/api/spend-queues/x"}, {"POST", "/api/merges/queues"}, {"PATCH", "/api/merges/queues/3"},
		{"PUT", "/api/cloud/collab-area"},
	} {
		assert.False(t, CollabStampRoute(c.m, c.p), c.m+" "+c.p)
		assert.Empty(t, CollabArea(c.m, c.p), c.m+" "+c.p)
	}
	assert.Equal(t, TierNever, Classify("PUT", "/api/cloud/collab-area", ""), "the area switches are set at this computer only: the route is not in the table")
}
