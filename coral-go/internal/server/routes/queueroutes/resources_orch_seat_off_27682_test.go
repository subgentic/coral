package queueroutes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #27682: with the grant's resources setting off, or its main switch off, the seat is refused as before (today's behaviour: the Operator only).
func TestTheSeatIsRefusedWhenTheResourcesSettingOrTheMainSwitchIsOff(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	ctx := context.Background()
	set := func(enabled, resources bool) {
		require.NoError(t, g.bs.SetOrchGrant(ctx, board.OrchGrant{Project: "alpha", Enabled: enabled, ResourcesEnabled: resources, SeatSession: "seat-1", MaxPerHour: 10, MaxLive: 5, IdleMin: 5}, "Operator"))
	}
	runner := epochBox(map[string]any{"os": "linux", "runner": "yes"}, nil)
	prelude := epochBox(map[string]any{"os": "linux"}, map[string]any{"prelude": ". ~/env.sh"})

	set(true, false)
	code, out := g.doAs("The Orchestrator", "seat-1", "PUT", "/api/resources/epoch", runner, false)
	assert.Equal(t, 403, code, "resources off: the runner fact is refused")
	assert.Equal(t, "runner_operator_only", out["code"])
	code, out = g.doAs("The Orchestrator", "seat-1", "PUT", "/api/resources/epoch", prelude, false)
	assert.Equal(t, 403, code, "resources off: the prelude is refused")
	assert.Equal(t, "prelude_operator_only", out["code"])
	code, _ = g.doAs("The Orchestrator", "seat-1", "POST", "/api/resources/epoch/cleanup/approve", map[string]any{"text": "x"}, false)
	assert.Equal(t, 403, code, "resources off: approving a cleanup is refused")

	set(false, true)
	code, _ = g.doAs("The Orchestrator", "seat-1", "PUT", "/api/resources/epoch", runner, false)
	assert.Equal(t, 403, code, "the main switch off: refused, whatever the resources setting says")

	set(true, true)
	code, _ = g.doAs("The Orchestrator", "seat-1", "PUT", "/api/resources/epoch", runner, false)
	assert.Equal(t, 200, code, "both on: allowed")

	got, err := g.bs.GetOrchGrant(ctx, "none-yet")
	require.NoError(t, err)
	assert.True(t, got.ResourcesEnabled, "the setting is on by default (the Operator's call)")
	assert.False(t, got.Enabled, "but a board with no grant has no seat and the main switch off, so nobody gets it")
}
