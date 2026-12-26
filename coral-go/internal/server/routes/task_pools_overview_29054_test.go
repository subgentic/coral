package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29054: GET /api/task-pools, every team's task pools in one answer for the Queues page.

func taskPoolsRig(t *testing.T) (*resRig, *board.Pool) {
	t.Helper()
	g := newResRig(t)
	h := &BoardHandler{bs: g.bs}
	g.r.(chi.Router).Get("/api/task-pools", h.TaskPoolsOverview)
	ctx := context.Background()
	g.subscribe("alpha", "Lead", "Orchestrator", true)
	g.subscribe("alpha", "Dev A", "Developer", false)
	g.subscribe("alpha", "Dev B", "Developer", false)
	g.subscribe("beta", "Writer", "Writer", false)
	backend, err := g.bs.CreatePool(ctx, "alpha", "Backend")
	require.NoError(t, err)
	require.NoError(t, g.bs.AddPoolMember(ctx, "alpha", backend.ID, "Dev A"))
	docs, err := g.bs.CreatePool(ctx, "beta", "Docs")
	require.NoError(t, err)
	require.NoError(t, g.bs.AddPoolMember(ctx, "beta", docs.ID, "Writer"))
	for _, tk := range []struct {
		board, title string
		pool         int64
	}{{"alpha", "Secret alpha task", backend.ID}, {"beta", "Secret beta task", docs.ID}} {
		task, err := g.bs.CreateTask(ctx, tk.board, tk.title, "", "high", "Operator")
		require.NoError(t, err)
		require.NoError(t, g.bs.SetTaskPool(ctx, tk.board, task.ID, &tk.pool))
	}
	mine, err := g.bs.CreateTask(ctx, "alpha", "Dev A's work", "", "medium", "Operator", "Dev A")
	require.NoError(t, err)
	_, err = g.bs.ClaimTask(ctx, "alpha", "Dev A", mine.ID)
	require.NoError(t, err)
	return g, backend
}

func TestTaskPoolsOverviewAnswersTheOperatorWithEveryTeamsPools(t *testing.T) {
	g, backend := taskPoolsRig(t)
	code, out := g.do("operator", "GET", "/api/task-pools", nil)
	require.Equal(t, http.StatusOK, code)
	byKey := map[string]map[string]any{}
	for _, p := range out["pools"].([]any) {
		m := p.(map[string]any)
		byKey[m["board"].(string)+"/"+m["name"].(string)] = m
	}
	require.Len(t, byKey, 4, "Team and one named pool on each of the two boards")
	b := byKey["alpha/Backend"]
	for _, field := range []string{"board", "id", "name", "builtin", "launch_template", "auto_launch", "members", "queued_tasks", "parked_count", "in_progress_count"} {
		assert.Contains(t, b, field, "the agreed shape")
	}
	assert.EqualValues(t, backend.ID, b["id"])
	assert.Equal(t, false, b["builtin"])
	assert.EqualValues(t, 0, b["parked_count"])
	assert.EqualValues(t, 1, b["in_progress_count"])
	members := b["members"].([]any)
	require.Len(t, members, 1)
	devA := members[0].(map[string]any)
	assert.Equal(t, "Dev A", devA["name"])
	assert.Equal(t, board.PoolMemberWorking, devA["state"])
	assert.Equal(t, "Dev A's work", devA["task_title"])
	queued := b["queued_tasks"].([]any)
	require.Len(t, queued, 1)
	q := queued[0].(map[string]any)
	assert.Equal(t, "Secret alpha task", q["title"])
	assert.Equal(t, "high", q["priority"])
	assert.NotEmpty(t, q["created_at"])
	assert.Equal(t, true, byKey["alpha/Team"]["builtin"])
	assert.Len(t, byKey["alpha/Team"]["members"], 2, "Team leaves the Orchestrator out")
	assert.Equal(t, "Secret beta task", byKey["beta/Docs"]["queued_tasks"].([]any)[0].(map[string]any)["title"])
}

// Through Coral Hub the list is the owner's alone: a grantee, and a server collaborator's own headers without the connector's stamp, read nothing of any team.
func TestTaskPoolsOverviewThroughTheHubIsTheOwnersAlone(t *testing.T) {
	g, _ := taskPoolsRig(t)
	withLabel(t, ownerLabel, nil)
	get := func(hdr map[string]string) (int, string) {
		req := httptest.NewRequest(http.MethodGet, "/api/task-pools", nil)
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		g.r.ServeHTTP(rec, req)
		return rec.Code, rec.Body.String()
	}
	grantee := granteeHeaders()
	collab := granteeHeaders()
	collab[tunnel.HubServerCollabHeader] = "hub-user-5555eeee"
	for name, hdr := range map[string]map[string]string{"a grantee": grantee, "a collaborator the connector did not stamp": collab} {
		code, body := get(hdr)
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.Contains(t, body, "owner_only", name)
		for _, leak := range []string{"Secret alpha task", "Secret beta task", "Dev A", "Backend", "Docs"} {
			assert.NotContains(t, body, leak, name)
		}
	}
	code, body := get(ownerHeaders(ownerLabel))
	assert.Equal(t, http.StatusOK, code, "the owner")
	assert.Contains(t, body, "Secret alpha task")
	assert.Contains(t, body, "Secret beta task")
}

// The route tables: an agent's token is refused (operator-only), the Hub carries it for the owner only, and a server collaborator is never stamped on it.
func TestTaskPoolsOverviewRouteDecisions(t *testing.T) {
	_, operatorOnly := operatorOnlyRoutes["GET /api/task-pools"]
	assert.True(t, operatorOnly, "an agent's token is refused: the list names every team's agents, tasks and goals")
	pattern, mode := tunnel.OwnerRoute(http.MethodGet, "/api/task-pools")
	assert.Equal(t, "/api/task-pools", pattern)
	assert.Equal(t, tunnel.OwnerRefuse, mode)
	assert.Equal(t, tunnel.TierView, tunnel.Classify(http.MethodGet, "/api/task-pools", ""))
	assert.Equal(t, tunnel.TierNever, tunnel.Classify(http.MethodGet, "/api/task-pools", "board=alpha"), "it takes no query")
	assert.True(t, tunnel.CollabStampRoute(http.MethodGet, "/api/task-pools"), "a server collaborator is stamped on it with the other Queues reads (server_collab_areas/1, task #29335)")
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch} {
		assert.Equal(t, tunnel.TierNever, tunnel.Classify(method, "/api/task-pools", ""), method)
	}
}

// Task #29527: the overview carries each pool's pickup history: the latest pickups newest first, and the totals.
func TestTaskPoolsOverviewCarriesThePoolsPickupHistory(t *testing.T) {
	g, backend := taskPoolsRig(t)
	ctx := context.Background()
	queued, err := g.bs.CreateTask(ctx, "alpha", "Picked from Backend", "", "low", "Operator")
	require.NoError(t, err)
	require.NoError(t, g.bs.SetTaskPool(ctx, "alpha", queued.ID, &backend.ID))
	require.NoError(t, g.bs.AddPoolMember(ctx, "alpha", backend.ID, "Dev B"))
	_, err = g.bs.ClaimTask(ctx, "alpha", "Dev B", queued.ID)
	require.NoError(t, err)

	code, out := g.do("operator", "GET", "/api/task-pools", nil)
	require.Equal(t, http.StatusOK, code)
	byKey := map[string]map[string]any{}
	for _, p := range out["pools"].([]any) {
		m := p.(map[string]any)
		byKey[m["board"].(string)+"/"+m["name"].(string)] = m
	}
	b := byKey["alpha/Backend"]
	for _, field := range []string{"recent_pickups", "picked_up_count", "completed_count", "failed_count"} {
		assert.Contains(t, b, field, "the agreed shape")
	}
	assert.EqualValues(t, 1, b["picked_up_count"])
	assert.EqualValues(t, 0, b["completed_count"])
	assert.EqualValues(t, 0, b["failed_count"])
	pk := b["recent_pickups"].([]any)
	require.Len(t, pk, 1)
	p := pk[0].(map[string]any)
	assert.Equal(t, "Picked from Backend", p["title"])
	assert.Equal(t, "Dev B", p["agent"])
	assert.Equal(t, "in_progress", p["status"])
	assert.Equal(t, "low", p["priority"])
	assert.NotEmpty(t, p["picked_up_at"])
	assert.NotContains(t, p, "completed_at")
	assert.Equal(t, []any{}, byKey["beta/Docs"]["recent_pickups"], "a pool nobody took from lists [], not null")
	assert.EqualValues(t, 0, byKey["beta/Docs"]["picked_up_count"])
}
