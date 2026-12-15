package cloud

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #26618: whether a Hub has a Live a person can use is what that link's own tunnel Welcome advertised ("live", coral-hub's task #26620), read per link and never from another Hub link. With no tunnel
// for the link now it is unknown. UI availability only.
func TestHubLiveIsWhatThatLinksOwnHubAdvertised(t *testing.T) {
	e := newEnv(t)
	push := func(tunnel.LiveRequest) []byte { return []byte(`{"ok":true}`) }
	e.hub.liveHook.Store(push)
	e.hub.liveOn.Store(true) // hub1: Live on (live_push/1 and live)
	m, hub2, a, b := twoLinks(t, e, "view")
	hub2.liveHook.Store(push) // hub2: takes pushes, but its Live is not on (live_push/1 only)
	m.LinksChanged(context.Background())
	waitLink(t, m, b.LinkID, StateConnected)
	waitLink(t, m, a.LinkID, StateConnected)

	ctx := context.Background()
	on, known := m.HubLive(ctx, a.LinkID)
	assert.True(t, known)
	assert.True(t, on, "hub1 advertised live")
	on, known = m.HubLive(ctx, b.LinkID)
	assert.True(t, known)
	assert.False(t, on, "live_push/1 alone is not a Live a person can use")

	on, known = m.HubLive(ctx, "lnk-unknown")
	assert.False(t, on)
	assert.False(t, known, "no tunnel for that id: unknown, never another Hub's answer")
	m.StopLink(b.LinkID)
	on, known = m.HubLive(ctx, b.LinkID)
	assert.False(t, on)
	assert.False(t, known, "a link whose tunnel is gone is unknown, not the other Hub's answer")
	on, known = m.HubLive(ctx, "")
	assert.False(t, on || known)
}
