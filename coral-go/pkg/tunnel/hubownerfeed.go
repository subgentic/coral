package tunnel

import (
	"context"
	"net/http"
)

// The Hub's own background feed for the owner (task #29318): one person-less WebSocket per computer on which the computer tells the Hub which reviews wait for its owner (pending_reviews),
// so the Hub can notify them. It is not a person's stream: it carries no hub user, role, organisation, guide, collaborator or service stamp, so the computer records no one as present.
//
// The Hub says so with one field of the stream (Header.HubOwnerFeed), never an HTTP header a browser could send, and only DialOwnerFeed sets it. The stream is valid only as a WebSocket to
// exactly OwnerFeedPath with exactly OwnerFeedQuery, with a tier, and with no other identity; any other stream that carries the field is refused whole (Header.validate), never downgraded
// to a plain feed. The connector turns it into HubOwnerFeedHeader on that request and nowhere else, after removing whatever the request carried under that name.
//
// A connector older than this ignores the field: the feed works as an ordinary one and the computer sends no pending_reviews.

const (
	// HubOwnerFeedHeader is the local header the connector sets ("1") on the background feed's request.
	HubOwnerFeedHeader = "X-Coral-Hub-Owner-Feed"
	// OwnerFeedPath and OwnerFeedQuery are the one request the field is valid on.
	OwnerFeedPath  = "/ws/coral"
	OwnerFeedQuery = "feed=hub"
)

// ownerFeedStreamOK reports whether a stream's owner-feed field is consistent: absent, or on exactly the background feed's request with a tier and no other identity.
func (h Header) ownerFeedStreamOK() bool {
	if !h.HubOwnerFeed {
		return true
	}
	if _, ok := parseHubTier(h.HubTier); !ok {
		return false
	}
	return h.Kind == KindWS && h.Path == OwnerFeedPath && h.Query == OwnerFeedQuery &&
		h.HubUser == "" && h.HubRole == "" && h.HubOrg == "" && h.HubTeamRole == "" && h.HubUserID == "" &&
		h.GuideBoard == "" && h.GuideLabel == "" && h.GuideSince == "" &&
		!h.HubService && h.AskServer == "" && h.AskBoard == "" &&
		h.ServerCollabID == "" && h.CollabEpoch == ""
}

// ownerFeedStamped reports whether the stream is the Hub's background feed for the owner.
func ownerFeedStamped(h Header) bool { return h.HubOwnerFeed && h.ownerFeedStreamOK() }

// stampOwnerFeed sets HubOwnerFeedHeader on the request of a stream that is the background feed, after removing whatever the request carried. Any other stream gets none.
func stampOwnerFeed(out http.Header, h Header) {
	out.Del(HubOwnerFeedHeader)
	if ownerFeedStamped(h) {
		out.Set(HubOwnerFeedHeader, "1")
	}
}

// ownerFeedIdentityHeaders are the local headers that say who a tunnelled request is for: the background feed's request carries none of them.
var ownerFeedIdentityHeaders = []string{
	HubUserHeader, HubRoleHeader, HubOrgHeader, HubTeamRoleHeader, HubUserIDHeader,
	HubGuideBoardHeader, HubGuideLabelHeader, HubGuideSinceHeader,
	HubServiceHeader, HubAskServerHeader, HubAskBoardHeader,
	HubServerCollabHeader, HubCollabEpochHeader, ActorHeader, PersonHeader,
}

// OwnerFeedRequest reports whether r carries the connector's mark of the background feed exactly as the connector sets it: HubOwnerFeedHeader once with the value "1", on exactly
// OwnerFeedPath?OwnerFeedQuery, with no header that names a person, a guide, a collaborator, a service or an actor. A mark twice, or with any other value, is not one. It proves nothing by
// itself: the caller must first know the request came through its own connector (the connector's secret header), since anyone can send a header to the local port.
func OwnerFeedRequest(r *http.Request) bool {
	if marks := r.Header.Values(HubOwnerFeedHeader); len(marks) != 1 || marks[0] != "1" {
		return false
	}
	if r.URL.Path != OwnerFeedPath || r.URL.RawQuery != OwnerFeedQuery {
		return false
	}
	for _, n := range ownerFeedIdentityHeaders {
		if len(r.Header.Values(n)) != 0 {
			return false
		}
	}
	return true
}

// DialOwnerFeed opens the Hub's background feed for the owner of the computer behind s: a WebSocket to OwnerFeedPath?OwnerFeedQuery marked as the owner feed, with the tier of ctx
// (WithHubTier; none is sent as "view") and no person: a hub user, role, team, guide, collaborator or service in ctx is not sent. It is the only way to send the mark.
func (s *Session) DialOwnerFeed(ctx context.Context) (*WSConn, error) {
	tier := hubTierFrom(ctx)
	if _, ok := parseHubTier(tier); !ok {
		tier = "view"
	}
	return s.dialWS(ctx, Header{Kind: KindWS, Method: http.MethodGet, Path: OwnerFeedPath, Query: OwnerFeedQuery, HubTier: tier, HubOwnerFeed: true})
}
