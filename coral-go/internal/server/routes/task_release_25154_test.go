package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// #25154: a task's release label. Isolated board database, no git, no live Coral.

func TestOnlyAPlannerPlansATaskForARelease(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "team", "Orchestrator")
	base := server.URL + "/api/board/team"
	subscribeAgents(t, base, "Dev A")

	// created by hand with a plan
	resp := postJSON(t, base+"/tasks", map[string]any{"title": "ship it", "created_by": "Orchestrator", "assigned_to": "Dev A", "target_release": "v2.1.33"})
	require.Equal(t, http.StatusCreated, resp.StatusCode)
	created := decodeBody(t, resp)
	id := int64(created["id"].(float64))
	assert.Equal(t, "v2.1.33", created["target_release"])
	got, err := handler.bs.GetTask(context.Background(), "team", id)
	require.NoError(t, err)
	assert.Equal(t, "v2.1.33", got.TargetRelease, "task detail carries it")
	assert.Empty(t, got.ShippedIn, "nothing shipped yet, and shipped_in is never typed")

	// a bad release is refused, on create and on edit
	resp = postJSON(t, base+"/tasks", map[string]any{"title": "bad", "created_by": "Orchestrator", "target_release": "banana"})
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
	resp.Body.Close()
	resp = patchJSON(t, base+"/tasks/"+itoa(id), map[string]any{"subscriber_id": "Orchestrator", "target_release": "2.1.33.4"})
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
	resp.Body.Close()

	// the author may not name the release it rides in
	resp = patchJSON(t, base+"/tasks/"+itoa(id), map[string]any{"subscriber_id": "Dev A", "target_release": "v2.1.40"})
	assert.Equal(t, http.StatusForbidden, resp.StatusCode)
	resp.Body.Close()
	rel, _ := handler.bs.TargetReleaseOf(context.Background(), "team", id)
	assert.Equal(t, "v2.1.33", rel, "refused: the plan is as it was")

	// a planner changes it, sets next, then clears it
	resp = patchJSON(t, base+"/tasks/"+itoa(id), map[string]any{"subscriber_id": "Orchestrator", "target_release": "next"})
	require.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Equal(t, "next", decodeBody(t, resp)["target_release"])
	resp = patchJSON(t, base+"/tasks/"+itoa(id), map[string]any{"subscriber_id": "Orchestrator", "target_release": "none"})
	require.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Nil(t, decodeBody(t, resp)["target_release"])

	// it stands alone: mixed with another edit nothing is applied
	resp = patchJSON(t, base+"/tasks/"+itoa(id), map[string]any{"subscriber_id": "Orchestrator", "target_release": "v2.1.34", "priority": "high"})
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
	resp.Body.Close()
	rel, _ = handler.bs.TargetReleaseOf(context.Background(), "team", id)
	assert.Empty(t, rel)

	// a task an agent makes for itself cannot carry a plan
	resp = postJSON(t, base+"/tasks", map[string]any{"title": "mine", "created_by": "Dev A", "self": true, "target_release": "v2.1.33"})
	assert.Equal(t, http.StatusForbidden, resp.StatusCode)
	resp.Body.Close()
}

func TestAShippedReleaseIsOnlyEverReadFromGitAndTheFirstTagWins(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "team", "Orchestrator")
	base := server.URL + "/api/board/team"
	resp := postJSON(t, base+"/tasks", map[string]any{"title": "x", "created_by": "Orchestrator", "target_release": "v2.1.33"})
	require.Equal(t, http.StatusCreated, resp.StatusCode)
	id := int64(decodeBody(t, resp)["id"].(float64))
	ctx := context.Background()

	// a request cannot set shipped_in
	resp = patchJSON(t, base+"/tasks/"+itoa(id), map[string]any{"subscriber_id": "Orchestrator", "shipped_in": "v9.9.9"})
	resp.Body.Close()
	assert.Empty(t, handler.bs.ShippedOf(ctx, "team", id))

	// git said v2.1.34; a later answer never moves it; both labels are read
	require.NoError(t, handler.bs.RecordShipped(ctx, "team", id, "v2.1.34"))
	require.NoError(t, handler.bs.RecordShipped(ctx, "team", id, "v2.1.36"))
	got, err := handler.bs.GetTask(ctx, "team", id)
	require.NoError(t, err)
	assert.Equal(t, "v2.1.33", got.TargetRelease, "planned v2.1.33")
	assert.Equal(t, "v2.1.34", got.ShippedIn, "shipped v2.1.34: both are shown")
	var list board.Task
	list.BoardID, list.ID = "team", id
	tasks := []board.Task{list}
	require.NoError(t, handler.bs.FillTargetReleases(ctx, tasks))
	assert.Equal(t, "v2.1.33", tasks[0].TargetRelease)
	assert.Equal(t, "v2.1.34", tasks[0].ShippedIn)
}

func TestTheBoardsTaskListFiltersByRelease(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "team", "Orchestrator")
	base := server.URL + "/api/board/team"
	ctx := context.Background()
	mk := func(title, plan string) int64 {
		resp := postJSON(t, base+"/tasks", map[string]any{"title": title, "created_by": "Orchestrator", "body": "long text", "target_release": plan})
		require.Equal(t, http.StatusCreated, resp.StatusCode)
		return int64(decodeBody(t, resp)["id"].(float64))
	}
	a, b, c := mk("planned", "v2.1.33"), mk("shipped", "v2.1.32"), mk("other", "v2.1.40")
	require.NoError(t, handler.bs.RecordShipped(ctx, "team", b, "v2.1.33"))

	got := getJSON(t, base+"/tasks?release=v2.1.33", http.StatusOK)
	rows, _ := got["tasks"].([]any)
	require.Len(t, rows, 2)
	byID := map[int64]map[string]any{}
	for _, r := range rows {
		m := r.(map[string]any)
		byID[int64(m["id"].(float64))] = m
	}
	assert.Contains(t, byID, a)
	assert.Contains(t, byID, b)
	assert.NotContains(t, byID, c)
	assert.Equal(t, "v2.1.32", byID[b]["target_release"], "planned for v2.1.32 ...")
	assert.Equal(t, "v2.1.33", byID[b]["shipped_in"], "... shipped in v2.1.33: the row says both")
	assert.Nil(t, byID[a]["body"], "list fields only")

	getJSON(t, base+"/tasks?release=banana", http.StatusBadRequest)
	getJSON(t, base+"/tasks?release=next", http.StatusBadRequest)
	getJSON(t, base+"/tasks?release=v2.1.33&status=all", http.StatusBadRequest)
}
