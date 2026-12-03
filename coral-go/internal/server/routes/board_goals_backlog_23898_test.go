package routes

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #23898 at the routes: a held task is announced to nobody, starting the goal tells each owner once in task order, and the backlog is shown only to the Orchestrator among the agents.
func TestABacklogGoalAtTheRoutes(t *testing.T) {
	server, h := setupBoardTestServer(t)
	ctx := context.Background()
	registerTaskPlanner(t, h, "team", "Orchestrator")
	for _, who := range []string{"Dev", "QA"} {
		_, err := h.bs.Subscribe(ctx, "team", who, who, "", nil, "mentions", false)
		require.NoError(t, err)
	}
	call := goalCall(t, server.URL)
	posts := func(having string) []string {
		t.Helper()
		h.WaitBackground()
		msgs, err := h.bs.ListMessages(ctx, "team", 200, 0, 0)
		require.NoError(t, err)
		var out []string
		for _, m := range msgs {
			if strings.Contains(m.Content, having) {
				out = append(out, m.Content)
			}
		}
		return out
	}

	code, g := call("POST", "/api/board/team/goals", map[string]any{"title": "Secret plan", "state": "proposed", "driver": "QA", "subscriber_id": "Operator"})
	require.Equal(t, http.StatusCreated, code, "%v", g)
	id := int64(g["id"].(float64))
	goalPath := "/api/board/team/goals/" + itoa(id)

	var ids []int64
	for _, who := range []string{"QA", "Dev"} {
		code, task := call("POST", "/api/board/team/tasks", map[string]any{"title": "work for " + who, "created_by": "Orchestrator", "assigned_to": who, "goal_id": id})
		require.Equal(t, http.StatusCreated, code, "%v", task)
		assert.Equal(t, true, task["goal_held"])
		assert.Contains(t, task["warning"], "is in the backlog; it starts when the Operator starts the goal")
		ids = append(ids, int64(task["id"].(float64)))
	}
	for _, who := range []string{"Dev", "QA"} {
		code, out := call("POST", "/api/board/team/tasks/"+itoa(ids[0])+"/reassign", map[string]any{"subscriber_id": "Orchestrator", "assignee": who})
		require.Equal(t, 200, code, "%v", out)
	}
	code, free := call("POST", "/api/board/team/tasks", map[string]any{"title": "work for nobody", "created_by": "Orchestrator", "goal_id": id})
	require.Equal(t, http.StatusCreated, code, "%v", free)
	assert.Empty(t, posts("@Dev"), "no notice for a held task, nor for the goal")
	assert.Empty(t, posts("@QA"))
	assert.Empty(t, posts("@notify-all"))
	assert.Empty(t, posts("held; goal"), "not even a line about it")
	code, nudged := call("POST", "/api/board/team/tasks/"+itoa(ids[0])+"/nudge?subscriber_id=Orchestrator", map[string]any{})
	assert.Equal(t, http.StatusBadRequest, code, "%v", nudged)
	assert.Contains(t, nudged["error"], "is in the backlog")

	code, out := call("POST", "/api/board/team/tasks/claim", map[string]any{"subscriber_id": "Dev", "task_id": ids[1]})
	assert.NotEqual(t, 200, code)
	assert.Contains(t, out["error"], "goal #"+itoa(id)+" is in the backlog; it starts when the Operator starts the goal")

	// Who is shown the backlog: the dashboard (no name) and the Orchestrator; another agent is not.
	listed := func(query string) int {
		t.Helper()
		code, out := call("GET", "/api/board/team/goals"+query, nil)
		require.Equal(t, 200, code, "%v", out)
		return len(goalsOf(t, out))
	}
	assert.Equal(t, 1, listed(""), "the dashboard")
	assert.Equal(t, 1, listed("?state=proposed&as=Orchestrator"))
	assert.Equal(t, 0, listed("?state=proposed&as=Dev"))
	assert.Equal(t, 0, listed("?state=proposed,active,blocked,done,dropped&as=Dev"))
	assert.Equal(t, 0, listed("?as=Dev"))
	code, out = call("GET", goalPath+"?as=Orchestrator", nil)
	assert.Equal(t, 200, code, "%v", out)
	code, out = call("GET", goalPath+"?as=Dev", nil)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "goal #"+itoa(id)+" is in the backlog: only the Operator and the team's Orchestrator read it", out["error"])
	assert.NotContains(t, out, "title")

	// Start: each held task's notice once, in task order, the driver and the Orchestrator told, and the answer says who.
	code, out = call("PATCH", goalPath, map[string]any{"state": "active", "subscriber_id": "Operator"})
	require.Equal(t, 200, code, "%v", out)
	assert.Equal(t, []any{map[string]any{"task_id": float64(ids[0]), "assignee": "QA"}, map[string]any{"task_id": float64(ids[1]), "assignee": "Dev"}}, out["released"])
	assert.Equal(t, map[string]any{"to_backlog": false, "unassigned": float64(1), "orchestrator": "Orchestrator",
		"owners": []any{map[string]any{"task_id": float64(ids[0]), "assignee": "QA"}, map[string]any{"task_id": float64(ids[1]), "assignee": "Dev"}}}, out["backlog"])
	notices := posts("assigned to you, run 'coral-board task claim")
	require.Len(t, notices, 2, "%v", notices)
	assert.Contains(t, notices[0], "@QA [Task #"+itoa(ids[0]))
	assert.Contains(t, notices[1], "@Dev [Task #"+itoa(ids[1]))
	assert.Len(t, posts("you now drive this goal"), 1)
	assert.Len(t, posts("a new goal was made"), 1)
	code, out = call("PATCH", goalPath, map[string]any{"state": "active", "subscriber_id": "Operator"})
	require.Equal(t, 200, code, "%v", out)
	assert.Nil(t, out["released"])
	assert.Len(t, posts("assigned to you, run 'coral-board task claim"), 2, "told once")
	assert.Equal(t, 1, listed("?as=Dev"))

	// Back to the backlog only while nothing is under way.
	code, out = call("POST", "/api/board/team/tasks/claim", map[string]any{"subscriber_id": "Dev", "task_id": ids[1]})
	require.Equal(t, 200, code, "%v", out)
	code, out = call("PATCH", goalPath, map[string]any{"state": "proposed", "subscriber_id": "Operator"})
	assert.Equal(t, http.StatusConflict, code, "%v", out)
	assert.Contains(t, out["error"], "#"+itoa(ids[1])+" is in progress with Dev")

	// With nothing under way it moves at once: the owners of its held tasks and the Orchestrator are told not to start them, by number only; a second start tells the Orchestrator again.
	code, out = call("POST", "/api/board/team/tasks/"+itoa(ids[1])+"/complete", map[string]any{"subscriber_id": "Dev", "message": "done"})
	require.Equal(t, 200, code, "%v", out)
	code, out = call("PATCH", goalPath, map[string]any{"state": "proposed", "subscriber_id": "Operator"})
	require.Equal(t, 200, code, "%v", out)
	freeID := int64(free["id"].(float64))
	assert.Equal(t, map[string]any{"to_backlog": true, "held": []any{float64(ids[0]), float64(freeID)}, "orchestrator": "Orchestrator",
		"owners": []any{map[string]any{"task_id": float64(ids[0]), "assignee": "QA"}}}, out["backlog"])
	back := posts("moved to the backlog")
	require.Len(t, back, 1)
	assert.Equal(t, "@QA @Orchestrator [Goal #"+itoa(id)+"] moved to the backlog; do not start its held tasks: #"+itoa(ids[0])+", #"+itoa(freeID), back[0])
	code, out = call("PATCH", goalPath, map[string]any{"state": "active", "subscriber_id": "Operator"})
	require.Equal(t, 200, code, "%v", out)
	assert.Len(t, posts("started from the backlog"), 1)

	// A held task taken off a backlog goal is announced at once.
	code, g = call("POST", "/api/board/team/goals", map[string]any{"title": "Another", "state": "proposed", "subscriber_id": "Operator"})
	require.Equal(t, http.StatusCreated, code, "%v", g)
	code, task := call("POST", "/api/board/team/tasks", map[string]any{"title": "moved out", "created_by": "Orchestrator", "assigned_to": "QA", "goal_id": g["id"]})
	require.Equal(t, http.StatusCreated, code, "%v", task)
	moved := itoa(int64(task["id"].(float64)))
	assert.Empty(t, posts("moved out"))
	code, out = call("PUT", "/api/board/team/tasks/"+moved+"/goal", map[string]any{"goal_id": nil, "subscriber_id": "Orchestrator"})
	require.Equal(t, 200, code, "%v", out)
	assert.Len(t, posts("moved out"), 1)
}
