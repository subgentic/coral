package queueroutes

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29236: the queue's settings and a resources.yml through the API. The Operator or an Orchestrator may change either; an agent may not; nothing changes without a call.

const importYAML = `
resources:
  - name: box9
    slots: 2
    lease: 20m
    idle_grace: 5m
    match: ["cargo test"]
    how_to: "Claim it, then run tests over ssh box9."
settings:
  queue:
    default_lease: 45m
`

func TestTheSettingsAreTheBuiltInValuesUntilSomeoneChangesThemAndAreKept(t *testing.T) {
	g := newResRig(t)
	code, got := g.do("operator", "GET", "/api/resource-settings", nil)
	require.Equal(t, 200, code)
	s := got["settings"].(map[string]any)
	assert.Equal(t, "30m0s", s["default_lease"])
	assert.Equal(t, "3m0s", s["idle_grace"])
	assert.EqualValues(t, 3, s["entries_per_agent"])
	assert.Equal(t, got["defaults"], got["settings"])

	code, got = g.do("operator", "PUT", "/api/resource-settings", map[string]any{"default_lease": "10m", "entries_per_agent": 5, "aging_step": "off"})
	require.Equal(t, 200, code, got)
	_, got = g.do("operator", "GET", "/api/resource-settings", nil)
	s = got["settings"].(map[string]any)
	assert.Equal(t, "10m0s", s["default_lease"])
	assert.EqualValues(t, 5, s["entries_per_agent"])
	assert.Equal(t, "off", s["aging_step"])
	assert.Equal(t, "3m0s", s["idle_grace"], "a field left out is kept")
	assert.Equal(t, 10*time.Minute, g.mgr.Queue().DefaultLease(), "and the running queue uses it")
}

func TestARefusedSettingIsA400AndChangesNothing(t *testing.T) {
	g := newResRig(t)
	for _, body := range []map[string]any{{"default_lease": "5s"}, {"entries_per_agent": 0}, {"wait_stale": "soon"}} {
		code, _ := g.do("operator", "PUT", "/api/resource-settings", body)
		assert.Equal(t, 400, code, body)
	}
	_, got := g.do("operator", "GET", "/api/resource-settings", nil)
	assert.Equal(t, got["defaults"], got["settings"])
}

func TestOnlyTheOperatorOrAnOrchestratorChangesTheSettingsOrImportsAFile(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "Plain Dev", "Developer", false)
	g.subscribe("alpha", "The Orchestrator", "Orchestrator", true)
	for _, c := range []struct {
		method, path string
		body         map[string]any
	}{
		{"PUT", "/api/resource-settings", map[string]any{"default_lease": "10m"}},
		{"POST", "/api/resource-import", map[string]any{"yaml": importYAML}},
	} {
		code, _ := g.do("", c.method, c.path, c.body)
		assert.Equal(t, 403, code, c.path+": nobody verified")
		code, _ = g.do("token:Plain Dev", c.method, c.path, c.body)
		assert.Equal(t, 403, code, c.path+": an agent that is not an Orchestrator")
		code, out := g.do("token:The Orchestrator", c.method, c.path, c.body)
		assert.Equal(t, 200, code, c.path+": an Orchestrator, %v", out)
	}
}

func TestAnImportDefinesTheFilesResourcesAndSettingsAndACheckChangesNothing(t *testing.T) {
	g := newResRig(t)
	code, got := g.do("operator", "POST", "/api/resource-import?check=1", map[string]any{"yaml": importYAML})
	require.Equal(t, 200, code, got)
	assert.Equal(t, true, got["dry_run"])
	assert.Equal(t, true, got["settings_changed"])
	assert.Empty(t, g.mgr.Queue().All(), "a check defines nothing")

	code, got = g.do("operator", "POST", "/api/resource-import", map[string]any{"yaml": importYAML})
	require.Equal(t, 200, code, got)
	assert.Equal(t, false, got["dry_run"])
	code, got = g.do("operator", "GET", "/api/resources/box9", nil)
	require.Equal(t, 200, code)
	assert.EqualValues(t, 2, got["slots"])
	assert.Equal(t, 45*time.Minute, g.mgr.Queue().DefaultLease())
	st, err := g.mgr.Queue().Status("box9")
	require.NoError(t, err)
	assert.Equal(t, 5*time.Minute, st.Resource.IdleGrace)
}

func TestABadFileIsA400WithTheResourceAndFieldNamedAndDefinesNothing(t *testing.T) {
	g := newResRig(t)
	code, got := g.do("operator", "POST", "/api/resource-import", map[string]any{"yaml": "resources:\n  - {name: a, slots: 1, lease: soon, description: x}\n  - {name: b, slots: 1, description: x}\n"})
	assert.Equal(t, 400, code)
	assert.Contains(t, got["error"], `resource "a": lease`)
	assert.Empty(t, g.mgr.Queue().All(), "b, which was fine, was not defined either")
	code, got = g.do("operator", "POST", "/api/resource-import", map[string]any{"yaml": "resources:\n  - {name: a, slots: 1, facts: {runner: \"yes\"}, description: x}\n"})
	assert.Equal(t, 400, code)
	assert.Contains(t, got["error"], "only the Operator")
}

func TestAResourceMadeByTheApiCanCarryItsOwnIdleGrace(t *testing.T) {
	g := newResRig(t)
	code, _ := g.do("operator", "PUT", "/api/resources/box9", map[string]any{"slots": 1, "idle_grace_seconds": 90})
	require.Equal(t, 200, code)
	st, _ := g.mgr.Queue().Status("box9")
	assert.Equal(t, 90*time.Second, st.Resource.IdleGrace)
	code, _ = g.do("operator", "PUT", "/api/resources/box9", map[string]any{"slots": 2})
	require.Equal(t, 200, code)
	st, _ = g.mgr.Queue().Status("box9")
	assert.Equal(t, 90*time.Second, st.Resource.IdleGrace, "a redefine that leaves it out keeps it")
	code, _ = g.do("operator", "PUT", "/api/resources/box9", map[string]any{"slots": 2, "idle_grace_seconds": 2})
	assert.Equal(t, 400, code, "out of bounds")
}
