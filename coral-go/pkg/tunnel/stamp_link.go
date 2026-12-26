package tunnel

import (
	"net/http"
	"regexp"
)

// The link stamp (#20312, multi-Hub design v2 2.5): which Hub link a forwarded request arrived on, and which Hub person is behind it. Both are the connector's own words, set after scrub
// from what it knows of the connection, never read from the request: a Hub cannot send either header in any spelling, and the local server honours them only beside the connector's
// per-process via secret.
const (
	// LinkHeader carries the id of the cloud_link whose own token authenticated this tunnel (lnk-<8 hex>). It is on every forwarded request, HTTP and WebSocket.
	LinkHeader = "X-Coral-Hub-Link"
	// ActorHeader carries the Hub person's label (hub-user-<8 hex>) from the stream, on a write (and on the two people reads, #28912). It is attribution and nothing else: no tier, owner, grant or Allow answer may read it
	// as authority (the owner stamp stays the only authority). It is separate from HubUserHeader, whose behaviour is unchanged.
	ActorHeader = "X-Coral-Hub-Actor"
	// PersonHeader carries the Hub person's versioned 128-bit id (hub-person-v1-<32 hex>, task #29631) from the stream, exactly where ActorHeader is stamped and nowhere else. It is attribution and the key of a person's own name,
	// never authority; the label above stays for display. The Hub cannot send it in any spelling (scrub removes it), and the server reads it only beside the connector's secret, as exactly one value.
	PersonHeader = "X-Coral-Hub-Person"
)

var linkIDValue = regexp.MustCompile(`^lnk-[0-9a-f]{8}$`)

// ValidLinkID reports whether s is a link id as this Coral makes them.
func ValidLinkID(s string) bool { return len(s) == 12 && linkIDValue.MatchString(s) }

// stampLink sets LinkHeader to the connection's link id, after removing whatever the request carried. A connection with no well-formed id stamps nothing: the server refuses such a tunneled
// request, so no request is ever served without a link.
func stampLink(out http.Header, linkID string) {
	out.Del(LinkHeader)
	if ValidLinkID(linkID) {
		out.Set(LinkHeader, linkID)
	}
}

// stampActor sets ActorHeader from the stream's own HubUser on a request that changes something (not GET or HEAD), after removing whatever the request carried. No well-formed label, no header.
// Three reads are the exception (#28912, #29454): GET /api/people, GET /api/people/me and GET /api/record-actors answer "who am I" for the Hub person behind the stream, so they need the label too; without it the server builds the
// viewer's key from an empty person and a second Hub person on the same link reads the first one's name. Still attribution only: those two replies are the viewer's own key and names, never authority.
func stampActor(out http.Header, h Header, method, decodedPath string) {
	out.Del(ActorHeader)
	out.Del(PersonHeader)
	if !ValidHubUser(h.HubUser) {
		return
	}
	if method == http.MethodGet || method == http.MethodHead {
		if method != http.MethodGet || !actorReadRoute(decodedPath) {
			return
		}
	}
	out.Set(ActorHeader, h.HubUser)
	if ValidHubPerson(h.HubPerson) { // beside the label, never alone: a stream with a bad label stamps neither
		out.Set(PersonHeader, h.HubPerson)
	}
}

// actorReadRoute is the four GET routes (the fourth, GET /api/device-keys/self of task #29631, answers whether the stamp carried the person's 128-bit id) that answer for the Hub person behind the stream (GET /api/record-actors since task #29454, so a collaborator's own key is in the reply).
func actorReadRoute(decodedPath string) bool {
	return decodedPath == "/api/people" || decodedPath == "/api/people/me" || decodedPath == "/api/record-actors" || decodedPath == "/api/device-keys/self"
}

// stampActorWS sets ActorHeader on a WebSocket upgrade from the stream's own HubUser, after removing whatever the request carried (#20405). An upgrade is a GET and stampActor leaves a GET with no actor, but a
// terminal stream carries keystrokes: the computer records the (link, Hub person) pair at connect and at close, and the person can only come from here. It is attribution only, as for a write.
func stampActorWS(out http.Header, h Header) {
	out.Del(ActorHeader)
	out.Del(PersonHeader)
	if ValidHubUser(h.HubUser) {
		out.Set(ActorHeader, h.HubUser)
		if ValidHubPerson(h.HubPerson) {
			out.Set(PersonHeader, h.HubPerson)
		}
	}
}
