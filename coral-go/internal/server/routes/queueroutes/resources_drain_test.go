package queueroutes

import (
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"strings"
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

func TestDrainNoticeUsesCallersBoardAndOnlyChanges(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	g.subscribe("beta", "Other", "Developer", false)
	for _, drained := range []bool{true, true, false, false} {
		code, _ := g.do("token:The Orchestrator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1, "drained": drained, "project": "beta"})
		require.Equal(t, 200, code)
	}
	messages, err := g.bs.ListMessages(t.Context(), "alpha", 50, 0, 0)
	require.NoError(t, err)
	var notices []string
	for _, m := range messages {
		if strings.Contains(m.Content, "resource mac-heavy") {
			notices = append(notices, m.Content)
		}
	}
	require.Len(t, notices, 2)
	assert.Contains(t, strings.Join(notices, "\n"), "[Coral] The Orchestrator drained resource mac-heavy.")
	assert.Contains(t, strings.Join(notices, "\n"), "[Coral] The Orchestrator undrained resource mac-heavy.")
	other, err := g.bs.ListMessages(t.Context(), "beta", 50, 0, 0)
	require.NoError(t, err)
	assert.Empty(t, other)
}
