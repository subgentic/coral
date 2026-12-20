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

	"github.com/subgentic/coral/internal/board"
)

// Task #28338: PUT /api/board/{project}/settings configures goals_remind_min (default 30, custom, 0,
// out-of-range rejected with 400) and GET /api/board/{project}/goals returns goals_remind_min + goals_digest.
func TestBoardSettingsAndGoalsAPIGoalsRemindMin(t *testing.T) {
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	_, err := h.bs.CreateGoal(ctx, "team", board.GoalInput{Title: "Ship", DoneWhen: "Green", State: board.GoalActive, CreatedBy: "Operator"})
	require.NoError(t, err)

	r := chi.NewRouter()
	r.Get("/api/board/{project}/settings", h.GetBoardSettings)
	r.Put("/api/board/{project}/settings", h.UpdateBoardSettings)
	r.Get("/api/board/{project}/goals", h.ListGoals)

	getGoals := func() map[string]any {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/board/team/goals?state=active,blocked", nil))
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		var got map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
		return got
	}

	// Default is 30 and goals_digest is non-empty.
	g0 := getGoals()
	assert.Equal(t, float64(30), g0["goals_remind_min"])
	assert.NotEmpty(t, g0["goals_digest"])

	// Update to 15 via PUT /api/board/team/settings.
	put := func(payload string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPut, "/api/board/team/settings", bytes.NewBufferString(payload))
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(w, req)
		return w
	}
	w := put(`{"subscriber_id":"Operator","goals_remind_min":15}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, float64(15), getGoals()["goals_remind_min"])

	// Update to 0 ("only on goal changes").
	w = put(`{"subscriber_id":"Operator","goals_remind_min":0}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, float64(0), getGoals()["goals_remind_min"])

	// Negative / above max rejected with 400.
	w = put(`{"subscriber_id":"Operator","goals_remind_min":-1}`)
	assert.Equal(t, http.StatusBadRequest, w.Code)
	w = put(`{"subscriber_id":"Operator","goals_remind_min":9999}`)
	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Equal(t, float64(0), getGoals()["goals_remind_min"])
}
