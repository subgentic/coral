package queueroutes

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/resources"
)

// Design-14170 Areas 8 and 9: the Operator, at this computer, reads and changes the policy; nobody else.
func TestOnlyTheOperatorReadsAndChangesTheResourcePolicy(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	policy, err := resources.OpenPolicy("")
	require.NoError(t, err)
	g.h.Policy = policy

	code, got := g.do("operator", "GET", "/api/resource-policy", nil)
	require.Equal(t, 200, code)
	assert.Equal(t, []any{"claude", "codex", "pi"}, got["enforce"], "the default policy")
	assert.EqualValues(t, 1024, got["veto"].(map[string]any)["min_mem_mb"])

	for _, as := range []string{"token:The Orchestrator", ""} {
		code, _ = g.do(as, "GET", "/api/resource-policy", nil)
		assert.Equal(t, 403, code, "%q may not read it", as)
		code, _ = g.do(as, "PUT", "/api/resource-policy", map[string]any{"enforce": []string{}})
		assert.Equal(t, 403, code, "%q may not change it", as)
	}
	assert.Equal(t, []string{"claude", "codex", "pi"}, policy.Get().Enforce, "and nothing changed")

	code, got = g.do("operator", "PUT", "/api/resource-policy", map[string]any{"enforce": []string{"claude"}, "veto": map[string]any{"min_disk_gb": 9, "pool_min_mem_mb": map[string]int{"gradle-pool": 4096}}})
	require.Equal(t, 200, code, got)
	assert.Equal(t, []any{"claude"}, got["enforce"])
	assert.Equal(t, []string{"claude"}, policy.Get().Enforce, "applied at once")
	assert.Equal(t, 9, policy.Get().Veto.MinDiskGB)
	assert.Equal(t, 1024, policy.Get().Veto.MinMemMB, "a field left out is the default")

	code, got = g.do("operator", "PUT", "/api/resource-policy", map[string]any{"enforce": []string{"emacs"}})
	assert.Equal(t, 400, code, got)
	assert.Equal(t, []string{"claude"}, policy.Get().Enforce, "a refused policy changes nothing")
	code, _ = g.do("operator", "PUT", "/api/resource-policy", map[string]any{"veto": map[string]any{"min_mem_mb": -3}})
	assert.Equal(t, 400, code)
}
