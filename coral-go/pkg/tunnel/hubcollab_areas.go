package tunnel

import "sort"

// Server collaborators on Analytics, Resources, Queues and Automations (Hub #28858, task #29335; the contract of task #29332 as Security Reviewer and coral-hub accepted it).

// CapServerCollabAreas is the capability "server_collab_areas/1" in Hello.Capabilities: on this Coral a server collaborator is stamped on the routes of collabAreaRoutes and on no other route of
// those four areas. It means exactly that list: a later widening gets its own capability, never a silent change of this one. A Coral without it answers a collaborator 403 owner_only on the reads and
// records the three workflow actions with no collaborator identity, as v2.2.4 does, so the Hub offers these areas to a collaborator only where it reads this.
const CapServerCollabAreas = "server_collab_areas/1"

// The four areas. Each has a switch at this computer (settings hub_collab_area_<area>, written only by the person here): off, the machine answers a collaborator 403 collab_area_off with the area's
// name before any handler runs. The connector stamps either way: the switch is the machine's answer, never the Hub's.
const (
	CollabAreaAnalytics   = "analytics"
	CollabAreaResources   = "resources"
	CollabAreaQueues      = "queues"
	CollabAreaAutomations = "automations"
)

// CollabAreas lists the four areas in a fixed order.
func CollabAreas() []string {
	return []string{CollabAreaAnalytics, CollabAreaResources, CollabAreaQueues, CollabAreaAutomations}
}

// collabAreaRoutes is the allow list of "server_collab_areas/1", by "METHOD pattern" of the route table, with the area each belongs to. Every other owner route under the denied prefixes of
// hubcollab.go stays denied. Not here on purpose:
//   - GET /api/analytics/task-costs: its reply is a cost for each task beside the agent it is assigned to, and its assigned_to filter adds up one agent's cost (Security's S2, held with #19968).
//   - the two automation "seen" marks and GET /api/activity (S7): the Operator's own unread dot and the Operator's own record.
//   - every write of these areas but the three workflow actions below, which a collaborator could already make as ordinary Hub traffic; here they are owner routes (OwnerSees) so the Activity row is
//     collab:<id>.
var collabAreaRoutes = map[string]string{
	"GET /api/analytics/activity":       CollabAreaAnalytics,
	"GET /api/analytics/efficiency":     CollabAreaAnalytics,
	"GET /api/analytics/inbox-vs-chat":  CollabAreaAnalytics,
	"GET /api/analytics/resource-queue": CollabAreaAnalytics,
	"GET /api/analytics/tasks":          CollabAreaAnalytics,

	"GET /api/resources":         CollabAreaResources,
	"GET /api/resources/history": CollabAreaResources,
	"GET /api/resources/{name}":  CollabAreaResources,
	"GET /api/resource-spread":   CollabAreaResources,

	"GET /api/queues":              CollabAreaQueues,
	"GET /api/queues/templates":    CollabAreaQueues,
	"GET /api/queues/{name}":       CollabAreaQueues,
	"GET /api/task-pools":          CollabAreaQueues,
	"GET /api/spend-queues":        CollabAreaQueues,
	"GET /api/spend-queues/{name}": CollabAreaQueues,
	"GET /api/merges":              CollabAreaQueues,
	"GET /api/merges/queues":       CollabAreaQueues,
	"GET /api/merges/queues/{id}":  CollabAreaQueues,

	"GET /api/scheduled/jobs":                    CollabAreaAutomations,
	"GET /api/scheduled/jobs/{id}":               CollabAreaAutomations,
	"GET /api/scheduled/jobs/{id}/runs":          CollabAreaAutomations,
	"GET /api/scheduled/runs/recent":             CollabAreaAutomations,
	"GET /api/automations/runs":                  CollabAreaAutomations,
	"GET /api/workflows":                         CollabAreaAutomations,
	"GET /api/workflows/runs/recent":             CollabAreaAutomations,
	"GET /api/workflows/by-name/{name}":          CollabAreaAutomations,
	"GET /api/workflows/{id}":                    CollabAreaAutomations,
	"GET /api/workflows/{id}/runs":               CollabAreaAutomations,
	"GET /api/workflows/runs/{id}":               CollabAreaAutomations,
	"POST /api/scheduled/validate-cron":          CollabAreaAutomations,
	"POST /api/workflows/{id}/trigger":           CollabAreaAutomations,
	"POST /api/workflows/by-name/{name}/trigger": CollabAreaAutomations,
	"POST /api/workflows/runs/{id}/kill":         CollabAreaAutomations,
}

// CollabArea is the area of "server_collab_areas/1" that (method, decodedPath) belongs to, "" for a route that is in none. The machine asks it before a collaborator's request reaches a handler.
func CollabArea(method, decodedPath string) string {
	pattern, mode := OwnerRoute(method, decodedPath)
	if mode != OwnerRefuse && mode != OwnerSees {
		return ""
	}
	if method == "HEAD" {
		method = "GET"
	}
	return collabAreaRoutes[OwnerRouteKey(method, pattern)]
}

// CollabAreaRoute is one route of the allow list.
type CollabAreaRoute struct{ Method, Pattern, Area string }

// CollabAreaRoutes lists the allow list, sorted by area and then by route, for the census tests and the endpoint matrix.
func CollabAreaRoutes() []CollabAreaRoute {
	var out []CollabAreaRoute
	for _, r := range OwnerRoutes() {
		if a, ok := collabAreaRoutes[OwnerRouteKey(r.Method, r.Pattern)]; ok {
			out = append(out, CollabAreaRoute{Method: r.Method, Pattern: r.Pattern, Area: a})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Area != out[j].Area {
			return out[i].Area < out[j].Area
		}
		if out[i].Pattern != out[j].Pattern {
			return out[i].Pattern < out[j].Pattern
		}
		return out[i].Method < out[j].Method
	})
	return out
}
