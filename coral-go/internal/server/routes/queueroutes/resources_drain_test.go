package queueroutes

import (
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"testing"
)

func TestDrainIsManagerOnlyAndOmissionPreservesState(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "Plain Dev", "Developer", false)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	for _, actor := range []string{"operator", "token:The Orchestrator"} {
		for _, drain := range []bool{true, false} {
			code, out := g.do(actor, "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1, "drained": drain})
			require.Equal(t, 200, code)
			assert.Equal(t, drain, out["drained"] == true)
			code, out = g.do("token:Plain Dev", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1, "drained": !drain})
			assert.Equal(t, 403, code)
			assert.Equal(t, "manager_only", out["code"])
		}
	}
	code, _ := g.do("operator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1, "drained": true})
	require.Equal(t, 200, code)
	code, out := g.do("operator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 2})
	require.Equal(t, 200, code)
	assert.Equal(t, true, out["drained"])
}
