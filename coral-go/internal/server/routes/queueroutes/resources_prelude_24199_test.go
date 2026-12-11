package queueroutes

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24199, Security's MUST 7: a box's prelude is the Operator's alone, at this computer.
func TestABoxPreludeIsTheOperatorsAlone(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	box := func(prelude string) map[string]any {
		m := map[string]any{"slots": 2, "machine": "epoch", "where": "remote"}
		if prelude != "" {
			m["prelude"] = prelude
		}
		return m
	}
	code, out := g.do("token:The Orchestrator", "PUT", "/api/resources/epoch", box(". /ci/env.sh"))
	assert.Equal(t, 403, code, "an Orchestrator cannot set it")
	assert.Equal(t, "prelude_operator_only", out["code"])
	code, _ = g.do("operator", "PUT", "/api/resources/epoch", box(". /ci/env.sh"))
	require.Equal(t, 200, code)
	code, _ = g.do("token:The Orchestrator", "PUT", "/api/resources/epoch", box(""))
	require.Equal(t, 200, code, "an Orchestrator's redefine that leaves it out keeps it")
	_, got := g.do("operator", "GET", "/api/resources/epoch", nil)
	assert.Equal(t, ". /ci/env.sh", got["prelude"])
	code, _ = g.do("token:The Orchestrator", "PUT", "/api/resources/epoch", box("none"))
	assert.Equal(t, 403, code, "nor clear it")
	code, _ = g.do("operator", "PUT", "/api/resources/epoch", box("none"))
	require.Equal(t, 200, code)
	_, got = g.do("operator", "GET", "/api/resources/epoch", nil)
	assert.Empty(t, got["prelude"])
	code, _ = g.do("operator", "PUT", "/api/resources/epoch", box("a\x00b"))
	assert.Equal(t, 400, code, "a NUL is refused")
}
