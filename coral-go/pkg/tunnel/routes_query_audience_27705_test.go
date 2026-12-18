package tunnel

import (
	"strings"
	"testing"
)

// Only the docs reader takes audience (AgentDocsHandler.Get, the Person/Agent views). The generator once followed
// q.Get("q") as if it passed the request on, so every function named Get, the docs handler's among them, lent its
// parameters to the eight search routes that read q (task #27705). A route lists audience only when it is a docs route.
func TestOnlyTheDocsRoutesTakeAudience(t *testing.T) {
	for shape, spec := range routeQueries {
		_, path, _ := strings.Cut(shape, " ")
		if strings.HasPrefix(path, "/api/agent-docs") || strings.HasPrefix(path, "/docs") {
			continue
		}
		for _, p := range strings.Split(spec, ",") {
			if name, _, _ := strings.Cut(strings.TrimSuffix(p, "*"), "="); name == "audience" {
				t.Errorf("%s lists audience, which only the docs reader takes: a call the generator followed by name (tools/gen_route_queries.py), not a read of its own handler", shape)
			}
		}
	}
}
