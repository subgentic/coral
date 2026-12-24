package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Design-14170 Area 7: a team's board-post baseline setting is off by default, the Operator's or the Orchestrator's to change, and never through Coral Hub.
func TestHeavyPostRulesRoutes(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	for _, s := range []struct{ id, title, session string }{{"Orchestrator", "Orchestrator", "claude-orch"}, {"Dev", "Developer", "claude-dev"}} {
		_, err := h.bs.Subscribe(ctx, "team", s.id, s.title, s.session, nil, "all")
		require.NoError(t, err)
	}
	as := func(session string) func(*http.Request) {
		return func(r *http.Request) {
			*r = *r.WithContext(context.WithValue(r.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-" + session, SessionName: session}))
		}
	}
	p := map[string]string{"project": "team"}
	get := func(mod func(*http.Request)) (int, map[string]any) {
		return reviewSizeCall(h, h.GetHeavyPostRules, http.MethodGet, "/api/board/team/heavy-posts", "", p, mod)
	}
	put := func(body string, mod func(*http.Request)) (int, map[string]any) {
		return reviewSizeCall(h, h.PutHeavyPostRules, http.MethodPut, "/api/board/team/heavy-posts", body, p, mod)
	}

	code, out := get(nil)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, false, out["enabled"], "off by default")

	code, _ = get(as("claude-dev"))
	assert.Equal(t, http.StatusForbidden, code, "an agent reads nothing")
	code, _ = put(`{"enabled":true}`, as("claude-dev"))
	assert.Equal(t, http.StatusForbidden, code, "an agent changes nothing")
	code, _ = put(`{"enabled":true}`, func(r *http.Request) { r.Header.Set(tunnel.ViaHeader, "1") })
	assert.Equal(t, http.StatusForbidden, code, "never through Coral Hub")
	assert.Equal(t, tunnel.TierNever, tunnel.Classify(http.MethodPut, "/api/board/team/heavy-posts", ""))
	assert.Equal(t, tunnel.TierNever, tunnel.Classify(http.MethodGet, "/api/board/team/heavy-posts", ""))
	set, err := h.bs.GetHeavyRules(ctx, "team")
	require.NoError(t, err)
	assert.False(t, set.Enabled, "refused calls saved nothing")

	code, out = put(`{"enabled":true,"marker":"Build Slot","slot_phrases":["need the box"],"machines":[{"word":"box9","machine":"box9"}],"default_machine":"box9"}`, as("claude-orch"))
	require.Equal(t, http.StatusOK, code, "%v", out)
	set, _ = h.bs.GetHeavyRules(ctx, "team")
	assert.True(t, set.Enabled)
	assert.Equal(t, "build slot", set.Marker)
	assert.Equal(t, []string{"need the box"}, set.SlotPhrases)

	for _, bad := range []string{`{"enabled":true,"slot_phrases":[""]}`, `{"enabled":true,"machines":[{"word":"x"}]}`, `not json`, `{"enabled":true,"unknown":1}`} {
		code, _ = put(bad, nil)
		assert.Equal(t, http.StatusBadRequest, code, bad)
	}
	set, _ = h.bs.GetHeavyRules(ctx, "team")
	assert.Equal(t, "build slot", set.Marker, "a refused save changed nothing")
}
