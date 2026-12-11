package analyticsroutes

import (
	"context"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #24405: GET /api/analytics/task-costs is one page of the range's tasks with the totals and goals of all of them.
func TestAnalyticsTaskCostsPagesAndRefusesBadInput(t *testing.T) {
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "tc.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := board.NewStoreWithKey(filepath.Join(t.TempDir(), "board.db"), "")
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	ctx := context.Background()
	for i := 0; i < 7; i++ {
		_, err := bs.CreateTask(ctx, "team-a", "task "+string(rune('a'+i)), "", "medium", "op", "alpha")
		require.NoError(t, err)
	}
	h := NewTokenUsageHandler(db)
	h.SetBoardStore(bs)
	r := chi.NewRouter()
	r.Get("/api/analytics/task-costs", h.AnalyticsTaskCosts)

	var out struct {
		Tasks    []map[string]any    `json:"tasks"`
		Matching int64               `json:"matching"`
		HasMore  bool                `json:"has_more"`
		Limit    int                 `json:"limit"`
		Totals   map[string]any      `json:"totals"`
		Filters  map[string][]string `json:"filters"`
	}
	require.Equal(t, http.StatusOK, seriesGet(t, r, "/api/analytics/task-costs?limit=3", false, &out))
	assert.Len(t, out.Tasks, 3)
	assert.EqualValues(t, 7, out.Matching)
	assert.True(t, out.HasMore)
	assert.EqualValues(t, 7, out.Totals["tasks"])
	assert.Equal(t, []string{"alpha"}, out.Filters["assigned_to"])

	require.Equal(t, http.StatusOK, seriesGet(t, r, "/api/analytics/task-costs", false, &out))
	assert.Equal(t, 50, out.Limit, "a page is 50 unless asked")
	assert.False(t, out.HasMore)

	for _, bad := range []string{"limit=0", "limit=501", "limit=x", "offset=-1", "order=sideways", "sort=nope", "from=2026-01-01", "since=yesterday", "from=2026-12-04&to=2026-12-03"} {
		assert.Equal(t, http.StatusBadRequest, seriesGet(t, r, "/api/analytics/task-costs?"+bad, false, nil), bad)
	}
}
