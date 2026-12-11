package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Security's MUST on task #24529: through Coral Hub the task costs are the owner's alone, like the Analytics reads beside them (they name every team's tasks and agents): a grantee, another account's owner and an
// unlabelled caller get 403 owner_only; the owner and this computer's own dashboard read it.
func TestAnalyticsTaskCostsThroughTheHubIsOwnerOnly(t *testing.T) {
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "tc.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := board.NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	_, err = bs.CreateTask(context.Background(), "team-a", "PRIVATE-TITLE", "", "medium", "op", "alpha")
	require.NoError(t, err)
	h := NewTokenUsageHandler(db)
	h.SetBoardStore(bs)
	r := chi.NewRouter()
	r.Get("/api/analytics/task-costs", h.AnalyticsTaskCosts)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	for _, c := range hubCallers() {
		withLabel(t, c.label, nil)
		status, body := hubGet(t, srv.URL+"/api/analytics/task-costs", c.header)
		if c.allow {
			require.Equal(t, http.StatusOK, status, c.name+": "+body)
			continue
		}
		require.Equal(t, http.StatusForbidden, status, c.name)
		if !strings.Contains(c.name, "no enrolled label") {
			require.Contains(t, body, "owner_only", c.name)
		}
		require.NotContains(t, body, "PRIVATE-TITLE", c.name+": a refusal names no task")
	}
	withLabel(t, ownerLabel, nil)
	status, _ := hubGet(t, srv.URL+"/api/analytics/task-costs", nil)
	require.Equal(t, http.StatusOK, status)
}
