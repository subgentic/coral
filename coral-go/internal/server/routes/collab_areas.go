package routes

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

// A server collaborator on Analytics, Resources, Queues and Automations (Hub #28858, task #29335). The connector stamps a collaborator on the routes of tunnel.CollabAreaRoutes; what the collaborator
// then gets is decided here, on the machine, before the route's handler runs:
//
//  1. The area's switch at this computer (PUT /api/cloud/collab-area, the person here only). Off, or a settings store that cannot be read, answers 403 collab_area_off with the area's name. The Hub
//     never decides this: it only shows the answer.
//  2. No cost beside a name (Security's S2, held with #19968): GET /api/analytics/task-costs is not in the allow list at all, and the two Analytics reads that carry a cost for each group (tasks,
//     efficiency) leave that one field out for a collaborator. Totals over the whole range stay.
//
// Everything else a collaborator is sent on these routes is byte for byte what the owner is sent through the Hub: the same handler, the same Hub cut (HubFields, the queue and resource handlers'
// own cuts), which key on "through the Hub" and never on who is asking.

// collabAreaOffText is the fixed sentence of the refusal.
const collabAreaOffText = "The owner of this computer turned this off for the people they invited. It is changed on the computer running Coral."

// collabCostFields are the per-group cost fields a collaborator is not sent, by route pattern of the tunnel table.
var collabCostFields = map[string]string{
	"/api/analytics/tasks":      "cost_per_task",
	"/api/analytics/efficiency": "cost_usd_per_unit",
}

// CollabAreaGate is the middleware. get reads the settings on every request, so a switch turned off at this computer applies to the next request.
func CollabAreaGate(get func(context.Context) (map[string]string, error)) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !cloud.Tunneled(r) {
				next.ServeHTTP(w, r)
				return
			}
			area := tunnel.CollabArea(r.Method, r.URL.Path)
			if area == "" {
				next.ServeHTTP(w, r)
				return
			}
			if _, collab := collabCaller(r); !collab {
				next.ServeHTTP(w, r) // the owner, a grantee, a viewer: each as before
				return
			}
			var s map[string]string
			var err error
			if get != nil {
				s, err = get(r.Context())
			}
			if get == nil || err != nil || !CollabAreaOn(s, area) {
				writeJSON(w, http.StatusForbidden, map[string]string{"code": "collab_area_off", "area": area, "error": collabAreaOffText})
				return
			}
			pattern, _ := tunnel.OwnerRoute(r.Method, r.URL.Path)
			field, cut := collabCostFields[pattern]
			if !cut {
				next.ServeHTTP(w, r)
				return
			}
			hw := &holdingWriter{h: http.Header{}}
			next.ServeHTTP(hw, r)
			if hw.code == 0 {
				hw.code = http.StatusOK
			}
			var decoded map[string]any
			if err := json.Unmarshal(hw.buf.Bytes(), &decoded); err != nil {
				errInternalServer(w, "Not shown through Coral Hub") // a reply that cannot be read is not passed on: nothing uncut crosses
				return
			}
			if groups, ok := decoded["groups"].([]any); ok {
				for _, g := range groups {
					if m, ok := g.(map[string]any); ok {
						delete(m, field)
					}
				}
			}
			for k, v := range hw.h {
				if k != "Content-Length" {
					w.Header()[k] = v
				}
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(hw.code)
			_ = json.NewEncoder(w).Encode(decoded)
		})
	}
}
