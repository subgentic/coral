package tunnel

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #5610: one table says which routes are the owner's. The connector stamps the marker from it, and these tests hold it to the real
// connector (a stream's marker reaches every owner route for an owner and none for anyone else).

// instances turns a table pattern into concrete paths.
func instances(pattern string) []string {
	hex := strings.Repeat("a", 64)
	var out []string
	for _, id := range []string{"12", "x"} {
		p := strings.NewReplacer("{hex64}", hex, "{hex32}", hex[:32], "{goal}", "goal:team-a:12", "{diff}", "diff:coral-go-team:agent-12345:0123456789abcdef").Replace(pattern)
		segs := strings.Split(p, "/")
		for i, s := range segs {
			if strings.HasPrefix(s, "{") {
				segs[i] = map[bool]string{true: "team", false: id}[s == "{project}"]
			}
		}
		out = append(out, strings.Join(segs, "/"))
	}
	return out
}

// The table refuses the shapes around its owner routes: a short or upper-case hex key, an empty or two-segment board name, and a path below the auto-accept switch (the negative probes
// the hand-written list of #5575 kept, from the oracle test this replaced, #27571).
func TestTheNearMissesOfTheOwnerRoutesAreNotOwnerRoutes(t *testing.T) {
	hex := strings.Repeat("a", 64)
	for _, p := range []string{
		"/api/artifacts/" + hex[:63], "/api/artifacts/" + strings.ToUpper(hex), "/api/board/a/b/settings", "/api/board//settings", "/api/hub-auto-accept/x",
	} {
		for _, m := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch, http.MethodHead} {
			assert.False(t, IsOwnerRoute(m, p), "%s %s", m, p)
		}
	}
}

func TestEveryOwnerRouteIsInTheTableWithATierAndAMode(t *testing.T) {
	routes := OwnerRoutes()
	require.GreaterOrEqual(t, len(routes), 16, "the owner routes of #5307, #5280, #5575 and #5572")
	seen := map[string]bool{}
	for _, r := range routes {
		key := r.Method + " " + r.Pattern
		assert.False(t, seen[key], "listed twice: %s", key)
		seen[key] = true
		assert.NotEqual(t, TierNever, r.Tier, key)
		assert.True(t, r.Mode.Stamped(), key)
		// the table classifies the route the way it lists it
		p := instances(r.Pattern)[0]
		pattern, mode := OwnerRoute(r.Method, p)
		assert.Equal(t, r.Pattern, pattern, key)
		assert.Equal(t, r.Mode, mode, key)
		assert.Equal(t, r.Tier, Classify(r.Method, p, ""), key)
	}
	// the update status keeps its label optional (the handler decides what a non-owner sees); the relaunch, which installs and restarts a computer, refuses a non-owner before the handler and needs the label (#13258)
	_, m := OwnerRoute(http.MethodGet, UpdateStatusPath)
	assert.Equal(t, OwnerUpdate, m)
	assert.False(t, m.LabelRequired())
	assert.False(t, m.Refuses())
	_, m = OwnerRoute(http.MethodPost, UpdateRelaunchPath)
	assert.Equal(t, OwnerRefuse, m)
	assert.True(t, m.LabelRequired())
	assert.True(t, m.Refuses())
	_, m = OwnerRoute(http.MethodGet, "/api/artifacts")
	assert.True(t, m.LabelRequired())
	assert.True(t, m.Refuses())
	_, m = OwnerRoute(http.MethodGet, "/api/board/team/settings")
	assert.True(t, m.LabelRequired())
	assert.False(t, m.Refuses(), "the handler decides what a non-owner sees of the settings")
}

// Through the real connector: an owner stream gets the marker and the hub user on EVERY owner route of the table, a grantee's stream (with the marker forged on the request) gets none, and a
// route that is not an owner route gets none even for an owner. This is the census that would have caught #5575's artifact routes.
func TestTheRealConnectorStampsEveryOwnerRouteOfTheTableAndNothingElse(t *testing.T) {
	var mu sync.Mutex
	type seen struct{ method, path, role, user string }
	var got []seen
	local := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		got = append(got, seen{r.Method, r.URL.Path, r.Header.Get(HubRoleHeader), r.Header.Get(HubUserHeader)})
		mu.Unlock()
		w.WriteHeader(200)
	})
	hub := newHub(t, fastCfg())
	launch := func() Mode { return TierLaunch }
	sess, _ := connect(t, hub, local, func(l *LocalHandler) {
		l.MaxMode = launch
		l.AllowPath = nil
		l.AllowRequest = AllowRequest(launch)
	})
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	owner := WithHubUser(WithHubRole(WithHubTier(ctx, "launch"), "owner"), "hub-user-1234abcd")
	grantee := WithHubUser(WithHubTier(ctx, "launch"), "hub-user-9999ffff")
	forged := http.Header{"X-Coral-Hub-Role": {"owner"}, "x-coral-hub-role": {"owner"}}
	do := func(c context.Context, method, path string, hdr http.Header) {
		t.Helper()
		req, _ := http.NewRequestWithContext(c, method, "http://x"+path, strings.NewReader("{}"))
		for k, vs := range hdr {
			req.Header[k] = vs
		}
		resp, err := sess.RoundTrip(req)
		require.NoError(t, err, "%s %s", method, path)
		resp.Body.Close()
	}
	routes := OwnerRoutes()
	for _, r := range routes {
		p := instances(r.Pattern)[0]
		do(owner, r.Method, p, nil)
		do(grantee, r.Method, p, forged)
	}
	do(owner, http.MethodGet, "/api/board/team/status", forged) // not an owner route
	do(owner, http.MethodPost, "/api/board/team/tasks/12/reply", forged)
	mu.Lock()
	defer mu.Unlock()
	require.Len(t, got, 2*len(routes)+2)
	for i, r := range routes {
		o, g := got[2*i], got[2*i+1]
		assert.Equal(t, "owner", o.role, "%s %s: an owner stream", r.Method, r.Pattern)
		assert.Equal(t, "hub-user-1234abcd", o.user, "%s %s", r.Method, r.Pattern)
		assert.Empty(t, g.role, "%s %s: a grantee's stream, the forged marker dropped", r.Method, r.Pattern)
	}
	assert.Empty(t, got[len(got)-2].role, "not an owner route")
	assert.Empty(t, got[len(got)-1].role, "a write route that is not an owner route")
}

// #12377 (coral-hub's question): waits_on_this (what an agent's work blocks, #11455) never reached a Hub dashboard because GET /api/sessions/live was not an owner route, so the connector never stamped the owner marker on
// it and the machine could not tell the owner from a viewer. The list is an OwnerSees route: everyone still gets the list (nobody is refused, no owner label is required to read it), the stamped owner also gets the owner-only fields.
func TestTheLiveSessionListIsAnOwnerSeesRouteAndNothingAroundItChanged(t *testing.T) {
	pattern, mode := OwnerRoute(http.MethodGet, "/api/sessions/live")
	assert.Equal(t, "/api/sessions/live", pattern)
	assert.Equal(t, OwnerSees, mode, "stamped, and the handler decides what a non-owner gets")
	assert.True(t, IsOwnerRoute(http.MethodGet, "/api/sessions/live"), "so the connector stamps it")
	assert.False(t, mode.Refuses(), "a viewer or grantee still gets the list")
	assert.False(t, mode.RefusesLocal(), "and so does this computer's own dashboard")
	assert.Equal(t, TierView, Classify(http.MethodGet, "/api/sessions/live", ""), "it is still a view read")
	// the routes beside it are untouched: one agent's pages, its chat and the rest of the list's family are not owner routes
	for _, p := range []string{"/api/sessions/live/claude-x", "/api/sessions/live/claude-x/chat", "/api/sessions/live/claude-x/poll", "/api/sessions/live/claude-x/info", "/api/sessions/live/claude-x/capture"} {
		assert.False(t, IsOwnerRoute(http.MethodGet, p), p)
	}
	// only the read: nothing else on the exact path is an owner route
	for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch} {
		assert.False(t, IsOwnerRoute(m, "/api/sessions/live"), m)
	}
}
