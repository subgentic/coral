package tunnel

import "net/http"

// Server collaborators and the computer's update (Hub #29389 Slice B, task #29424).

// CapServerCollabUpdate is the capability "server_collab_update/1" in Hello.Capabilities: on this Coral a server collaborator is stamped on the three update routes of collabUpdateRoutes and on no other
// route under /api/system/. It means exactly that list: a later widening gets its own capability. It adds no switch: the computer's own "Coral Hub may update this computer" setting
// (hub_relaunch_updates, the owner's alone) decides for a collaborator exactly as it does for the owner, so a computer that does not let the Hub update it refuses a collaborator too. A Coral without it
// answers a collaborator 403 owner_only on these routes, as v2.2.6 does, so the Hub offers remote updates to a collaborator only where it reads this.
const CapServerCollabUpdate = "server_collab_update/1"

// collabUpdateRoutes is the allow list of "server_collab_update/1", by "METHOD pattern" of the route table: the status (which carries the acknowledgement a relaunch needs), the Hub's check (never
// installs) and the relaunch. Each stays at the tier the table gives it (Launch for the two writes), so a collaborator below Launch never reaches them. The update's settings (the automatic switch and
// the Hub's switch) are not here: they are the person at this computer's alone.
var collabUpdateRoutes = map[string]bool{
	"GET " + UpdateStatusPath:    true,
	"POST " + UpdateCheckPath:    true,
	"POST " + UpdateRelaunchPath: true,
}

// collabUpdateRoute reports whether (method, pattern) is one of the three and its owner mode is one the handler may decide on.
func collabUpdateRoute(method, pattern string, mode OwnerMode) bool {
	if method == http.MethodHead {
		method = http.MethodGet
	}
	if !collabUpdateRoutes[OwnerRouteKey(method, pattern)] {
		return false
	}
	return mode == OwnerRefuse || mode == OwnerUpdate
}
