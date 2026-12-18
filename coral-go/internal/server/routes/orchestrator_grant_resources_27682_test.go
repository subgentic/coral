package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #27682: the grant's resources setting is on by default, the Operator turns it off or on in the grant, a save that leaves it out (an older page) keeps it, and the change is in the grant log row.
func TestTheGrantsResourcesSettingIsOnByDefaultAndAnOlderPageKeepsIt(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	code, out := r.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, true, out["resources_enabled"], "on by default")

	code, out = r.operatorGrant("Orchestrator", map[string]any{"resources_enabled": false})
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, false, out["resources_enabled"], "the Operator turns it off")

	code, out = r.operatorGrant("Orchestrator", map[string]any{"max_live": 7})
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, false, out["resources_enabled"], "a save without it keeps what is saved")

	code, out = r.operatorGrant("Orchestrator", map[string]any{"resources_enabled": true})
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, true, out["resources_enabled"])
	g, err := r.h.bs.GetOrchGrant(context.Background(), orchBoard)
	require.NoError(t, err)
	assert.True(t, g.ResourcesEnabled)
}
