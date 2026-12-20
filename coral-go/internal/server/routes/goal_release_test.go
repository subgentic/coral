package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// A goal carries a release its tasks follow: only a planner sets it (others get 403), a task overrides it, and "inherit" clears the override.
func TestOnlyAPlannerSetsAGoalsReleaseAndItsTasksFollow(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "team", "Orchestrator")
	base := server.URL + "/api/board/team"
	subscribeAgents(t, base, "Dev A")
	ctx := context.Background()
	g, err := handler.bs.CreateGoal(ctx, "team", board.GoalInput{Title: "Goal", CreatedBy: "Operator"})
	require.NoError(t, err)
	gp := base + "/goals/" + itoa(g.ID)
	mk := func(title string) int64 {
		resp := postJSON(t, base+"/tasks", map[string]any{"title": title, "created_by": "Orchestrator", "goal_id": g.ID})
		require.Equal(t, http.StatusCreated, resp.StatusCode)
		return int64(decodeBody(t, resp)["id"].(float64))
	}
	follows, overrides := mk("follows"), mk("overrides")

	// another agent may not set it; a bad one is refused
	resp := patchJSON(t, gp, map[string]any{"subscriber_id": "Dev A", "target_release": "v2.2.0"})
	assert.Equal(t, http.StatusForbidden, resp.StatusCode)
	resp.Body.Close()
	assert.Equal(t, "", handler.bs.GoalTargetRelease(ctx, "team", g.ID), "refused: nothing set")
	resp = patchJSON(t, gp, map[string]any{"subscriber_id": "Orchestrator", "target_release": "banana"})
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
	resp.Body.Close()
	resp = patchJSON(t, gp, map[string]any{"subscriber_id": "Orchestrator", "target_release": "inherit"})
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode, "a goal has nothing to inherit from")
	resp.Body.Close()

	// the planner sets it
	resp = patchJSON(t, gp, map[string]any{"subscriber_id": "Orchestrator", "target_release": "v2.2.0"})
	require.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Equal(t, "v2.2.0", decodeBody(t, resp)["target_release"])
	task, err := handler.bs.GetTask(ctx, "team", follows)
	require.NoError(t, err)
	assert.Equal(t, "v2.2.0", task.TargetRelease)
	assert.Equal(t, board.ReleaseGoal, task.TargetReleaseFrom)

	// a task overrides it; inherit hands it back; the planner-only rule holds for inherit too
	resp = patchJSON(t, base+"/tasks/"+itoa(overrides), map[string]any{"subscriber_id": "Orchestrator", "target_release": "v2.1.9"})
	require.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Equal(t, "v2.1.9", decodeBody(t, resp)["target_release"])
	resp = patchJSON(t, base+"/tasks/"+itoa(overrides), map[string]any{"subscriber_id": "Dev A", "target_release": "inherit"})
	assert.Equal(t, http.StatusForbidden, resp.StatusCode)
	resp.Body.Close()
	resp = patchJSON(t, base+"/tasks/"+itoa(overrides), map[string]any{"subscriber_id": "Orchestrator", "target_release": "inherit"})
	require.Equal(t, http.StatusOK, resp.StatusCode)
	out := decodeBody(t, resp)
	assert.Equal(t, "v2.2.0", out["target_release"])
	assert.Equal(t, "goal", out["target_release_from"])
	// none overrides the goal: no release
	resp = patchJSON(t, base+"/tasks/"+itoa(overrides), map[string]any{"subscriber_id": "Orchestrator", "target_release": "none"})
	require.Equal(t, http.StatusOK, resp.StatusCode)
	out = decodeBody(t, resp)
	assert.Nil(t, out["target_release"])
	assert.Equal(t, "own", out["target_release_from"], "none is the task's own value")
}
