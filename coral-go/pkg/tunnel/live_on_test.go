package tunnel

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #26618 (coral-hub's #26620): "live" says the Hub's Live is on. A hub sends it only with live_push/1, when its live intake is bound (OnLive); chosen without the intake, or not chosen, it is not sent.
func TestLiveGoesOutOnlyWithABoundLiveIntake(t *testing.T) {
	onLive := func(context.Context, *Session, LiveRequest) RelayResponse { return RelayResponse{Status: 200} }
	bound := SessionConfig{OnLive: onLive}
	caps, _ := bound.advertisedHooks([]string{CapabilityLive, CapabilityLiveOn})
	assert.ElementsMatch(t, []string{CapabilityLive, CapabilityLiveOn}, caps)
	caps, _ = bound.advertisedHooks([]string{CapabilityLiveOn, CapabilityLive, CapabilityLiveOn})
	assert.ElementsMatch(t, []string{CapabilityLive, CapabilityLiveOn}, caps, "once, whatever the order")
	caps, _ = bound.advertisedHooks([]string{CapabilityLive})
	assert.Equal(t, []string{CapabilityLive}, caps, "a Hub whose Live is off takes pushes but does not say live")
	caps, _ = SessionConfig{}.advertisedHooks([]string{CapabilityLive, CapabilityLiveOn})
	assert.Empty(t, caps, "no intake: neither")
	caps, _ = SessionConfig{}.advertisedHooks([]string{CapabilityLiveOn})
	assert.Empty(t, caps)

	assert.True(t, (&ClientSession{capabilities: []string{CapabilityLive, CapabilityLiveOn}}).HubLiveOn())
	assert.False(t, (&ClientSession{capabilities: []string{CapabilityLive}}).HubLiveOn())
	assert.False(t, (&ClientSession{capabilities: []string{"live/1"}}).HubLiveOn(), "the exact string only")
}
