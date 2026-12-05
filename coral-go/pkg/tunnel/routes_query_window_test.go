package tunnel

import (
	"strings"
	"testing"
)

// The Analytics page's Custom range (task #24395) sends from and to on every read it makes; through Coral Hub a route whose
// table entry lacks them would have its query stripped or refused. The table is generated (tools/gen_route_queries.py), and a
// handler's reads moved into a helper the generator does not follow once dropped them (GET /api/token-usage/by-team lost its
// entry): this keeps every such route's from and to in the table.
func TestCustomRangeRoutesListFromAndTo(t *testing.T) {
	for _, shape := range []string{
		"GET /api/analytics/activity",
		"GET /api/analytics/efficiency",
		"GET /api/analytics/inbox-vs-chat",
		"GET /api/analytics/resource-queue",
		"GET /api/analytics/tasks",
		"GET /api/call-metrics/summary",
		"GET /api/token-usage/by-branch",
		"GET /api/token-usage/by-team",
		"GET /api/token-usage/summary",
		"GET /api/token-usage/timeseries",
	} {
		spec, ok := routeQueries[shape]
		if !ok {
			t.Errorf("%s has no entry in routeQueries: the Hub would refuse its query", shape)
			continue
		}
		have := map[string]bool{}
		for _, p := range strings.Split(spec, ",") {
			have[strings.SplitN(strings.TrimSuffix(p, "*"), "=", 2)[0]] = true
		}
		for _, want := range []string{"from", "to"} {
			if !have[want] {
				t.Errorf("%s lists %q, without %s: a Custom range through the Hub loses it", shape, spec, want)
			}
		}
	}
}
