package server

import (
	"net/http"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #23812 (asked by coral-hub's Security, from #23810): two ways a Hub request could skip the relayed-signature guard or the route table, pinned.
//
// How a Hub request reaches a handler (read on origin/main):
//   - pkg/tunnel LocalHandler (internal/cloud/manager.go:741, manager_links.go:188, key_bridge.go:106) forwards every Hub request as an HTTP call to LocalBaseURL, the main listener's port alone
//     (internal/startup/startup_services.go:550). There is no second listener a Hub request can be sent to.
//   - That listener's handler is srv.Router() (internal/startup/startup.go:372), wrapped only by requireTLSFromNetwork. buildRouter makes ONE chi router (internal/server/server.go:634).
//   - RelayedGuard is a root-level r.Use on that router (internal/server/router.go:87). In chi a root middleware runs before every route of the router, mounted sub-routers included, and chi panics
//     on a Use after a route is registered, so no route registered on it can come before the guard.
//   - Before a request gets that far the connector refuses a path the route table does not list (tunnel.AllowRequest, pkg/tunnel/routes.go:920), and the table's default is never.
// So case (a) cannot happen by a route on the router. What could still break it: the guard leaving the root chain, or a wildcard route that dispatches to routes of its own (chi.Walk sees only its
// pattern). Case (b) is held for every route the default build registers by TestCloudRouteCensus; the routes only a hub-mode build registers (--hub) were in no census.

func routerOf(t *testing.T, id string, mutate func(*config.Config)) chi.Routes {
	t.Helper()
	rt, ok := newE2ERemote(t, id, mutate).srv.Router().(chi.Routes)
	require.True(t, ok)
	return rt
}

func apiRoutes(t *testing.T, rt chi.Routes) map[string]bool {
	t.Helper()
	out := map[string]bool{}
	require.NoError(t, chi.Walk(rt, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if strings.HasPrefix(route, "/api/") || strings.HasPrefix(route, "/ws/") {
			out[method+" "+route] = true
		}
		return nil
	}))
	return out
}

// (a) The guard is in the router's root chain, in the default build and in a hub-mode build.
func TestRelayedGuardIsInTheRootMiddlewareOfEveryRouter(t *testing.T) {
	for name, mutate := range map[string]func(*config.Config){"default": nil, "hub mode": func(c *config.Config) { c.HubMode = true }} {
		rt := routerOf(t, "rg-"+strings.ReplaceAll(name, " ", "-"), mutate)
		var names []string
		found := false
		for _, mw := range rt.Middlewares() {
			fn := runtime.FuncForPC(reflect.ValueOf(mw).Pointer()).Name()
			names = append(names, fn)
			if strings.Contains(fn, ".RelayedGuard.") { // inlined into useMiddleware: "(*Server).useMiddleware.RelayedGuard.func22"
				found = true
			}
		}
		assert.True(t, found, "%s: RelayedGuard is not in the router's root middleware, so a route would reach its handler with no relayed-signature check: %v", name, names)
	}
}

// (a) No route under /api or /ws is a wildcard that dispatches to routes the census cannot see, except these two, and both are never forwarded by the connector.
var wildcardDispatchers = map[string]bool{
	"/api/workflows/runs/{runID}/steps/{stepIndex}/files/*": true, // a file of a run, inside one handler
	"/api/remote/{server}/*":                                true, // hub mode: the proxy to another computer (the hub's own), every method
}

func TestNoApiRouteIsAWildcardThatDispatchesOutsideTheCensus(t *testing.T) {
	for name, mutate := range map[string]func(*config.Config){"default": nil, "hub mode": func(c *config.Config) { c.HubMode = true }} {
		for key := range apiRoutes(t, routerOf(t, "wc-"+strings.ReplaceAll(name, " ", "-"), mutate)) {
			method, route, _ := strings.Cut(key, " ")
			if !strings.HasSuffix(route, "/*") {
				continue
			}
			assert.True(t, wildcardDispatchers[route], "%s: %s is a wildcard route: the routes it serves are in no census and no golden; list its sub-routes as real routes, or add it here with the reason it is never forwarded", name, key)
			assert.Equal(t, tunnel.TierNever, tunnel.Classify(method, concrete(route), ""), "%s: %s must never be forwarded by the connector", name, key)
		}
	}
}

// (b) A route only a hub-mode build registers is in no golden. Each such route must be one the connector never forwards: the day one is allowed, the census has to list it.
func TestRoutesOnlyHubModeRegistersAreNeverForwarded(t *testing.T) {
	base := apiRoutes(t, routerOf(t, "hub-base", nil))
	var extra []string
	for key := range apiRoutes(t, routerOf(t, "hub-extra", func(c *config.Config) { c.HubMode = true })) {
		if base[key] {
			continue
		}
		extra = append(extra, key)
		method, route, _ := strings.Cut(key, " ")
		assert.Equal(t, tunnel.TierNever, tunnel.Classify(method, concrete(route), ""), "%s is registered only in hub mode, so cloud_routes.golden does not list it, yet the connector would forward it", key)
	}
	sort.Strings(extra)
	assert.NotEmpty(t, extra, "hub mode registers routes of its own (/api/servers...): the build under test is not a hub build")
}
