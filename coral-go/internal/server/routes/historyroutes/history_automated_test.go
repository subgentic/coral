package historyroutes

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #26579: History leaves out the chats automated runs started (a job, an API run, a workflow step, and a run that never wrote a line) unless asked, and says how many it left out.
func TestHistoryLeavesOutAutomatedRunsByDefault(t *testing.T) {
	ctx := context.Background()
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "chats.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "boards.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	h := NewHistoryHandler(db, &config.Config{}, bs)
	stamp := time.Now().UTC().Format(time.RFC3339)
	for _, id := range []string{"mine", "job-run", "api-run", "wf-step"} {
		require.NoError(t, h.ss.UpsertSessionIndex(ctx, &store.SessionIndex{SessionID: id, SourceType: "claude", SourceFile: "/fixture/" + id, FirstTimestamp: &stamp, LastTimestamp: &stamp, MessageCount: 2, AgentName: id}))
	}
	require.NoError(t, h.ss.SetSessionOrigin(ctx, "job-run", store.OriginJob, "1"))
	require.NoError(t, h.ss.SetSessionOrigin(ctx, "api-run", store.OriginOneshot, "2"))
	require.NoError(t, h.ss.SetSessionOrigin(ctx, "wf-step", store.OriginWorkflow, "3"))
	// a run whose agent never wrote a line
	_, err = db.ExecContext(ctx, `INSERT INTO scheduled_jobs(name, cron_expr, repo_path, prompt, created_at, updated_at) VALUES ('nightly', '0 3 * * *', '/fixture', 'p', ?, ?)`, stamp, stamp)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO scheduled_runs(job_id, session_id, status, scheduled_at, created_at) VALUES (1, 'never-wrote', 'failed', ?, ?)`, stamp, stamp)
	require.NoError(t, err)

	r := chi.NewRouter()
	r.Get("/api/sessions/history", h.ListSessions)
	get := func(path string) ([]string, int, bool) {
		req := httptest.NewRequest("GET", path, nil)
		req = req.WithContext(context.WithValue(req.Context(), routekit.CallerKindKey{}, routekit.CallerDashCookie))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		require.Equal(t, 200, rec.Code, rec.Body.String())
		var out struct {
			Sessions []struct {
				ID string `json:"session_id"`
			} `json:"sessions"`
			Hidden *int `json:"automated_hidden"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		ids := []string{}
		for _, s := range out.Sessions {
			ids = append(ids, s.ID)
		}
		n := 0
		if out.Hidden != nil {
			n = *out.Hidden
		}
		return ids, n, out.Hidden != nil
	}

	ids, hidden, said := get("/api/sessions/history?type=agent")
	assert.Equal(t, []string{"mine"}, ids)
	assert.Equal(t, 4, hidden, "three recorded origins and the run that never wrote a line")
	assert.True(t, said)

	ids, _, said = get("/api/sessions/history?type=agent&show_automated=1")
	assert.ElementsMatch(t, []string{"mine", "job-run", "api-run", "wf-step", "never-wrote"}, ids)
	assert.False(t, said, "nothing is hidden, so no count")

	ids, hidden, _ = get("/api/sessions/history?type=agent&agent_name=job-run")
	assert.Empty(t, ids, "a filter does not bring an automated chat back")
	assert.Equal(t, 1, hidden, "the count follows the filter")
}
