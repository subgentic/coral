package tunnel

import (
	"context"
	"errors"
	"time"
)

// Coral Live (#21064, design v4 section 1 and 14): a Coral may push a read-only picture of one team (a frame), tell the Hub a link was confirmed, and tell it a link was paused by this computer.
// It is a connector-opened stream of the kind "live", one request each, the same wire as the relay (inbound.go). The Hub advertises "live_push/1" in Welcome only for a tunnel it will take frames from;
// a connector never opens the kind otherwise, and a hub without an OnLive hook closes it at once. There is no Hub-opened route for live: the Hub can only answer, and what it answers is decoded
// strictly by the caller (a closed reply set that only ever turns things off).

// CapabilityLive is the capability a hub advertises when it takes live streams from this tunnel.
const CapabilityLive = "live_push/1"

// KindLive is the stream kind of a connector-opened live request.
const KindLive Kind = "live"

// The only live paths, and their request body caps.
const (
	LiveFramePath   = "/live/v1/frame"
	LiveConfirmPath = "/live/v1/confirm"
	LivePausedPath  = "/live/v1/paused"
	// The named viewers of a one-agent link live on the Hub (task #25883): list them, add one, remove one. The Hub answers with a closed JSON shape (live.DecodeViewers); a request body is at most LiveMaxViewers.
	LiveViewersPath       = "/live/v1/viewers"
	LiveViewersAddPath    = "/live/v1/viewers/add"
	LiveViewersRemovePath = "/live/v1/viewers/remove"
	// The computer makes its own link on the Hub (task #25891): {id, team}. The Hub's cap on the body is 1 KiB.
	LiveLinksCreatePath = "/live/v1/links/create"
	// The computer tells the Hub a link is stopped (task #25947): {"link":"<id>"}. It revokes the link for good; a repeat answers the same. Same opt-in, floor and caps as create.
	LiveLinksStopPath = "/live/v1/links/stop"

	LiveMaxFrame   = 64 << 10
	LiveMaxConfirm = 256
	LiveMaxPaused  = 256
	LiveMaxReply   = 1 << 10
	LiveMaxViewers = 512
	LiveMaxCreate  = 1 << 10
	// LiveMaxViewersReply is the largest reply the live stream carries: a list of 25 named viewers. The reply to a frame, a confirm or a paused message is still decoded within LiveMaxReply by the caller.
	LiveMaxViewersReply = 8 << 10
)

func liveCap(path string) int {
	switch path {
	case LiveFramePath:
		return LiveMaxFrame
	case LiveConfirmPath:
		return LiveMaxConfirm
	case LivePausedPath:
		return LiveMaxPaused
	case LiveViewersPath, LiveViewersAddPath, LiveViewersRemovePath:
		return LiveMaxViewers
	case LiveLinksCreatePath, LiveLinksStopPath:
		return LiveMaxCreate
	}
	return 0
}

// liveTimeout bounds a whole live request on the connector.
const liveTimeout = 10 * time.Second

var liveKind = &inboundKind{
	kind: KindLive, capability: CapabilityLive, pathCap: liveCap, maxReply: LiveMaxViewersReply, timeout: liveTimeout,
	busy:   []byte(`{"error":"rate_limited"}`),
	failed: []byte(`{"error":"bad_frame"}`),
}

// ErrLiveUnsupported: the hub didn't advertise live_push/1 for this tunnel.
var ErrLiveUnsupported = errors.New("tunnel: Coral Hub doesn't take live pushes for this server")

// LiveRequest is what the hub's OnLive hook gets: the path (one of the three live paths) and the body, already within its cap. The source computer is the Session's identity, never anything in the body.
type LiveRequest struct {
	Path string
	Body []byte
}

// LiveFunc handles one live request on the hub. It must check the account, the link and its state on every call.
type LiveFunc func(ctx context.Context, s *Session, req LiveRequest) RelayResponse

// CapabilityLiveOn is what a Hub advertises in Welcome when its Coral Live is on and its intake is bound for this tunnel (coral-hub's task #26620; Coral's task #26618). Unlike live_push/1, which a Hub
// that can take pushes sends whether or not Live is on there, it says the Hub has a Live a person can use. It is UI availability only, never authorization: the Hub still checks the account, the link and
// its state on every call. The exact string, with no version, is coral-hub's (msg #339867); it comes only with live_push/1, once the Hub's Live intake is bound.
const CapabilityLiveOn = "live"

// HubLiveOn reports whether the hub advertised CapabilityLiveOn for this tunnel.
func (c *ClientSession) HubLiveOn() bool { return c.advertised(CapabilityLiveOn) }

// CanLive reports whether the hub advertised live_push/1 for this tunnel.
func (c *ClientSession) CanLive() bool { return c.advertised(CapabilityLive) }

// Live sends one live request (a frame, a confirm or a paused message) and returns the hub's answer. It fails with ErrLiveUnsupported when the hub didn't advertise the capability.
func (c *ClientSession) Live(ctx context.Context, path string, body []byte) (RelayResponse, error) {
	return c.callInbound(ctx, liveKind, path, body, ErrLiveUnsupported)
}
