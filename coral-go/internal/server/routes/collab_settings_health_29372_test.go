package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29372 (#29370 item 2): a stamped server collaborator reads a team's health setup in GET settings (#28860: they write the team's settings), while a grantee, a forged stamp, a stamp with no epoch
// and a stamp the Hub's own owner marker does not back still get the settings without it.
func TestGetSettingsKeepsHealthForAStampedCollaboratorOnly(t *testing.T) {
	_, h := setupBoardTestServer(t)
	withLabel(t, ownerLabel, nil)
	_, err := h.bs.Subscribe(context.Background(), "team", "Dev", "Developer", "dev-session", nil, "all")
	require.NoError(t, err)

	collab := func(id, epoch string) map[string]string {
		hdr := map[string]string{tunnel.ViaHeader: ownerHeaders(ownerLabel)[tunnel.ViaHeader], tunnel.HubServerCollabHeader: id, tunnel.HubUserHeader: "hub-user-1234abcd"}
		if epoch != "" {
			hdr[tunnel.HubCollabEpochHeader] = epoch
		}
		return hdr
	}
	code, out := boardCall(t, h, http.MethodGet, "", collab(collabOne, "3"))
	require.Equal(t, 200, code)
	assert.Contains(t, out, "health", "a stamped collaborator keeps the health setup")
	assert.Contains(t, out, "cross_team_messaging")

	forged := collab(collabOne, "3")
	forged[tunnel.ViaHeader] = "1" // not the connector's secret: no stamp is believed
	for name, hdr := range map[string]map[string]string{
		"a grantee":         granteeHeaders(),
		"a forged via":      forged,
		"a stamp, no epoch": collab(collabOne, ""),
		"a malformed id":    collab("not-an-id", "3"),
	} {
		code, out = boardCall(t, h, http.MethodGet, "", hdr)
		require.Equal(t, 200, code, name)
		assert.NotContains(t, out, "health", name)
		assert.Contains(t, out, "cross_team_messaging", name+": the rest is unchanged")
	}
}

// Task #29372: with the connector now stamping POST a preset for a collaborator, the handler refuses them 403 owner_only and saves nothing, while a plain Interact guest (no collaborator stamp) is unchanged.
func TestAStampedCollaboratorIsRefusedAPresetCreateAndAGuestIsNot(t *testing.T) {
	holdSettingsNotices(t)
	withLabel(t, "hub-user-1234abcd", nil)
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "wm", "Lead", "Orchestrator", "", nil, "all")
	require.NoError(t, err)
	router := collabBoardRouter(h)
	const body = `{"id":"theirs","name":"Theirs","instructions":"Review nothing"}`

	w := hubCall(t, router, collabReq(t, "POST", "/api/board/wm/working-mode/presets", collabOne), body)
	assert.Equal(t, http.StatusForbidden, w.Code, w.Body.String())
	assert.Contains(t, w.Body.String(), "owner_only")
	presets, err := h.bs.ListWorkflowPresets(ctx, "wm")
	require.NoError(t, err)
	for _, p := range presets {
		assert.NotEqual(t, "theirs", p.ID, "a refused collaborator saved nothing")
	}

	guest := hubReq(t, "POST", "/api/board/wm/working-mode/presets", "", "hub-user-9999ffff") // a plain Hub guest: no role, no collaborator stamp
	w = hubCall(t, router, guest, body)
	assert.Equal(t, http.StatusCreated, w.Code, w.Body.String())
}
