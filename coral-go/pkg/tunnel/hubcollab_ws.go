package tunnel

import (
	"net/http"
	"strings"
)

// A server collaborator's terminal stream is theirs by name (Hub #29391, task #29394).

// CapServerCollabWSActor is the capability "server_collab_ws_actor/1" in Hello.Capabilities: on this Coral the upgrade of /ws/terminal/{name} carries a server collaborator's own stamp, so what they
// send through the socket (the composer's message, an Enter in the terminal) is recorded under collab:<id>, as POST /api/sessions/live/{name}/send is. A Coral without it records such a socket as
// an unnamed Hub person, so a Hub sends a collaborator's composer message over HTTP there. It is attribution only: the stamp changes no tier and opens no frame (FrameTier and the stream's own
// tier decide those, as before), and the revocation floor closes the stream as it closes every collaborator stream (collabGate).
const CapServerCollabWSActor = "server_collab_ws_actor/1"

const terminalWSPrefix = "/ws/terminal/"

// CollabStampWS reports whether decodedPath is the one upgrade a collaborator is stamped on: /ws/terminal/{name}, one segment and no more.
func CollabStampWS(decodedPath string) bool {
	name, ok := strings.CutPrefix(decodedPath, terminalWSPrefix)
	return ok && name != "" && !strings.Contains(name, "/")
}

// stampCollabWS sets the two collaborator headers, and the label the person is shown by, on the upgrade of a terminal stream whose stream carries a complete collaborator stamp. It runs after
// stampCollab, which has removed whatever the request carried under these names and stamps no upgrade (an upgrade is no owner route). Any other stream, and any other upgrade, gets nothing here.
func stampCollabWS(out http.Header, h Header, decodedPath string) {
	if !CollabStampWS(decodedPath) || !collabStamped(h) || !ValidHubUser(h.HubUser) {
		return
	}
	out.Set(HubServerCollabHeader, h.ServerCollabID)
	out.Set(HubCollabEpochHeader, h.CollabEpoch)
	out.Del(HubUserHeader)
	out.Set(HubUserHeader, h.HubUser)
}
