package hubproxy

import (
	"context"

	"github.com/coder/websocket"
)

// StatusAccessChanged closes a proxied WebSocket whose access was withdrawn (the server was
// revoked, or its access mode no longer allows the stream).
const StatusAccessChanged = websocket.StatusCode(4403)

// StreamPolicy lets the embedding hub constrain a proxied WebSocket for its whole life,
// beyond what was checked when it was opened.
type StreamPolicy struct {
	// AllowClientFrame is asked for every frame the browser sends. While it returns
	// false the frame is dropped (the terminal becomes read-only). Nil allows all.
	AllowClientFrame func() bool
	// ReadOnlyNotice, when set, is answered to the browser for each text frame dropped by
	// AllowClientFrame: the hub's hub_read_only frame fields (type, required, hub_mode, ...).
	// When the dropped frame is a JSON object with an integer "id" (terminal_input, #3276)
	// the answer carries that id, so the dashboard knows which input was refused. Frames
	// without an id are answered at most once per readOnlyNoticeEvery. Nil: drop silently.
	ReadOnlyNotice func() map[string]any
	// Closed, when closed, ends the bridge with StatusAccessChanged.
	Closed <-chan struct{}
	// ClientFrame, when set, is asked for every application frame (a whole text or binary message; ping, pong and close are the library's and never reach it) the browser sends, before it is forwarded, and
	// REPLACES AllowClientFrame. FrameDrop suppresses the frame and keeps the stream (the ReadOnlyNotice answer still applies); FrameClose suppresses it and ends both directions with StatusAccessChanged. The
	// payload is valid only during the call: do not keep, change or log it. It runs on the pump's goroutine and must not block. A panic or an unknown verdict is FrameClose. Nil: unchanged.
	ClientFrame func(typ websocket.MessageType, payload []byte) FrameVerdict
	// MachineFrame, when set, is asked for every application frame the machine sends, before it reaches the browser, with the type and the length only: never the payload. Only FrameAllow and FrameClose
	// are verdicts here: FrameDrop, an unknown verdict and a panic are FrameClose. It runs on the pump's goroutine and must not block. Nil: unchanged.
	MachineFrame func(typ websocket.MessageType, n int) FrameVerdict
}

// FrameVerdict is a frame hook's answer.
type FrameVerdict int

const (
	// FrameAllow forwards the frame (the zero value).
	FrameAllow FrameVerdict = iota
	// FrameDrop suppresses the frame and keeps the stream (browser frames only).
	FrameDrop
	// FrameClose suppresses the frame and ends both directions: the machine side at once, the browser with StatusAccessChanged.
	FrameClose
)

type policyKey struct{}

// WithStreamPolicy attaches a policy to the request context the Handler is served with.
func WithStreamPolicy(ctx context.Context, p StreamPolicy) context.Context {
	return context.WithValue(ctx, policyKey{}, p)
}

// PolicyFrom returns the policy on ctx, or the zero policy.
func PolicyFrom(ctx context.Context) StreamPolicy {
	p, _ := ctx.Value(policyKey{}).(StreamPolicy)
	return p
}
