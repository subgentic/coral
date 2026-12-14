package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #26306: review.required is a health key like the others: off by default, listed with what it accepts, set by the team's Orchestrator or the Operator, and by no other agent.
func TestReviewRequiredIsAHealthKeyOnlyTheOrchestratorSets(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	for _, s := range []struct{ id, title, session string }{{"Orchestrator", "Orchestrator", "claude-orch"}, {"Dev", "Developer", "claude-dev"}} {
		_, err := h.bs.Subscribe(ctx, "team", s.id, s.title, s.session, nil, "all")
		require.NoError(t, err)
	}
	put := func(body, session string) (int, map[string]any) {
		req := httptest.NewRequest(http.MethodPut, "/api/board/team/health/settings", bytes.NewReader([]byte(body)))
		req.Header.Set("Content-Type", "application/json")
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("project", "team")
		req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
		req = req.WithContext(context.WithValue(req.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-" + session, SessionName: session}))
		rec := httptest.NewRecorder()
		h.PutHealthSettings(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	assert.False(t, h.bs.GetHealthSettings(ctx, "team").Review.Required, "off by default")

	code, _ := put(`{"key":"review.required","value":"true"}`, "claude-dev")
	assert.Equal(t, http.StatusForbidden, code, "a worker cannot")
	assert.False(t, h.bs.GetHealthSettings(ctx, "team").Review.Required)
	code, _ = put(`{"health":{"review":{"required":true}}}`, "claude-dev")
	assert.Equal(t, http.StatusForbidden, code, "nor with the whole object")

	code, out := put(`{"key":"review.required","value":"true"}`, "claude-orch")
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.True(t, h.bs.GetHealthSettings(ctx, "team").Review.Required)
	code, _ = put(`{"key":"review.required","value":"maybe"}`, "claude-orch")
	assert.Equal(t, http.StatusBadRequest, code, "only on or off")
	code, out = put(`{"key":"review.required","value":"x","reset":true}`, "claude-orch")
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.False(t, h.bs.GetHealthSettings(ctx, "team").Review.Required, "reset puts it back off")
}
