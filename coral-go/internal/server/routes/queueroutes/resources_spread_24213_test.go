package queueroutes

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24213 (QA 2's SHOULD on #24199): a box's prelude is shell text; everyone but the Operator at this computer sees only that there is one, and the agent whose run needs it asks as the holder of a slot.
func TestThePreludeIsHiddenFromViewsAndGivenOnlyToTheHolder(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	g.subscribe("alpha", "Dev", "Backend Dev", false)
	g.subscribe("alpha", "Other", "Backend Dev", false)
	code, _ := g.do("operator", "PUT", "/api/resources/epoch", map[string]any{"slots": 1, "machine": "epoch", "where": "remote", "prelude": ". /ci/env.sh"})
	require.Equal(t, 200, code)
	_, got := g.do("token:The Orchestrator", "GET", "/api/resources/epoch", nil)
	assert.Empty(t, got["prelude"], "an Orchestrator does not see it")
	assert.Equal(t, true, got["has_prelude"])
	_, got = g.do("operator", "GET", "/api/resources/epoch", nil)
	assert.Equal(t, ". /ci/env.sh", got["prelude"])
	code, _ = g.do("token:Dev", "POST", "/api/resources/epoch/prelude", map[string]any{})
	assert.Equal(t, 403, code, "not a holder")
	code, _ = g.do("token:Dev", "POST", "/api/resources/epoch/claim", map[string]any{})
	require.Equal(t, 200, code)
	code, got = g.do("token:Dev", "POST", "/api/resources/epoch/prelude", map[string]any{})
	require.Equal(t, 200, code)
	assert.Equal(t, ". /ci/env.sh", got["prelude"])
	code, _ = g.do("token:Other", "POST", "/api/resources/epoch/prelude", map[string]any{})
	assert.Equal(t, 403, code, "another agent is not told")
}

// Task #24213: the report route answers from the queue's own history: a grant on a pool's member and the setup fault that closed it.
func TestTheSpreadRouteReportsRunsPerBoxAndSetupFaults(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "Dev", "Backend Dev", false)
	for _, n := range []string{"epoch", "mac"} {
		code, _ := g.do("operator", "PUT", "/api/resources/"+n, map[string]any{"slots": 1, "machine": n, "where": "remote", "facts": map[string]string{"runner": "yes"}})
		require.Equal(t, 200, code)
	}
	code, _ := g.do("operator", "PUT", "/api/resources/pool", map[string]any{"members": []string{"epoch", "mac"}})
	require.Equal(t, 200, code)
	code, _ = g.do("token:Dev", "POST", "/api/resources/pool/claim", map[string]any{})
	require.Equal(t, 200, code)
	code, _ = g.do("token:Dev", "POST", "/api/resources/pool/unhealthy", map[string]any{})
	require.Equal(t, 200, code)
	code, got := g.do("operator", "GET", "/api/resource-spread?since=1h", nil)
	require.Equal(t, 200, code)
	assert.EqualValues(t, 1, got["setup_faults"])
	runs := 0
	boxes, _ := got["boxes"].([]any)
	for _, b := range boxes {
		runs += int(b.(map[string]any)["runs"].(float64))
	}
	assert.Equal(t, 1, runs, "one grant, on one box")
	code, _ = g.do("operator", "GET", "/api/resource-spread?since=banana", nil)
	assert.Equal(t, 400, code)
}
