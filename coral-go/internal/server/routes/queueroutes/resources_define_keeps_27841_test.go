package queueroutes

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27841: `resource define epoch-go --slots 2 --description D` reset the machine and where of a resource that had them; the pool then granted the box and the claim ran on this computer.
func TestARedefineThroughTheRouteKeepsWhereAndMachineAndThePoolStillRoutes(t *testing.T) {
	g := newResRig(t)
	g.subscribe("alpha", "Dev", "Developer", false)
	code, out := g.do("operator", "PUT", "/api/resources/epoch-go", map[string]any{"slots": 6, "machine": "epoch", "where": "remote", "max_lease_seconds": 2700, "match": []string{"go test ./..."}, "description": "epoch: Linux box"})
	require.Equal(t, 200, code, "%v", out)
	code, out = g.do("operator", "PUT", "/api/resources/go-pool", map[string]any{"members": []string{"epoch-go"}, "description": "the Go pool"})
	require.Equal(t, 200, code, "%v", out)

	code, out = g.do("operator", "PUT", "/api/resources/epoch-go", map[string]any{"slots": 2, "description": "epoch: Linux box"}) // only the slots change
	require.Equal(t, 200, code, "%v", out)
	assert.EqualValues(t, 2, out["slots"])
	assert.Equal(t, "epoch", out["machine"], "the machine is kept")
	assert.Equal(t, "remote", out["where"], "and where it runs")
	assert.EqualValues(t, 2700, out["max_lease_seconds"], "and the lease")
	assert.Equal(t, []any{"go test ./..."}, out["match"], "and what claims it")

	code, out = g.do("token:Dev", "POST", "/api/resources/go-pool/claim", map[string]any{})
	require.Equal(t, 200, code, "%v", out)
	entry := out["entry"].(map[string]any)
	assert.Equal(t, "epoch", entry["machine"], "the pool still routes to the box")
	assert.Equal(t, "remote", entry["where"], "and says where it runs")

	code, out = g.do("operator", "PUT", "/api/resources/epoch-go", map[string]any{"slots": 2, "machine": "none"})
	require.Equal(t, 200, code, "%v", out)
	assert.Empty(t, out["machine"], "none clears it")
	assert.Equal(t, "remote", out["where"])
}
