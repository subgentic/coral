package routes

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29399 (coral-hub #378794): only ready tasks count against the assignment limit. An agent that holds backlog, parked, scheduled, dependency-blocked and registered-wait work is still given an urgent ready
// task; once it holds the limit of ready tasks the 409 says so and breaks the rest down, in the words and in the JSON.
func TestSetAsideWorkDoesNotRefuseAnUrgentAssignmentAndTheRefusalBreaksItDown(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "team", "Orchestrator")
	base := server.URL + "/api/board/team"
	for _, n := range []string{"Dev A", "Dev B"} {
		postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": n, "job_title": "Developer", "session_name": "claude-" + strings.ReplaceAll(n, " ", "-")}).Body.Close()
	}
	ctx := t.Context()
	add := func(who, title string) (int, int64) {
		resp := postJSON(t, base+"/tasks", map[string]any{"title": title, "created_by": "Orchestrator", "assigned_to": who})
		code := resp.StatusCode
		out := readBody(t, resp)
		id, _ := out["id"].(float64)
		return code, int64(id)
	}
	// Eight tasks for Dev A, each put aside as it is made, so the limit of 3 is never in the way: 2 backlog, 2 parked, 1 scheduled, 1 registered wait.
	for i := 0; i < 2; i++ {
		code, id := add("Dev A", "later")
		require.Equal(t, http.StatusCreated, code)
		_, err := handler.bs.SetBacklog(ctx, "team", id)
		require.NoError(t, err)
	}
	for i := 0; i < 2; i++ {
		code, id := add("Dev A", "parked")
		require.Equal(t, http.StatusCreated, code)
		_, err := handler.bs.ParkTask(ctx, "team", id, "waiting on the Operator", time.Time{})
		require.NoError(t, err)
	}
	code, id := add("Dev A", "scheduled")
	require.Equal(t, http.StatusCreated, code)
	_, err := handler.bs.ParkTask(ctx, "team", id, "starts later", time.Now().Add(5*time.Hour))
	require.NoError(t, err)
	code, id = add("Dev A", "waits")
	require.Equal(t, http.StatusCreated, code)
	_, err = handler.bs.SetTaskWaitOn(ctx, "team", id, board.TaskWaitOn{Condition: "CI", Reason: "red", Owner: "Dev A", SetBy: "Dev A"})
	require.NoError(t, err)
	code, depID := add("Dev B", "dependency")
	require.Equal(t, http.StatusCreated, code)
	resp := postJSON(t, base+"/tasks", map[string]any{"title": "blocked", "created_by": "Orchestrator", "assigned_to": "Dev A", "blocked_by": []int64{depID}})
	require.Equal(t, http.StatusCreated, resp.StatusCode, "a blocked task is not refused either")
	resp.Body.Close()

	// Seven tasks set aside or blocked: none of them is "waiting", so three urgent ready tasks are all taken.
	for i := 0; i < 3; i++ {
		code, _ := add("Dev A", "urgent")
		require.Equal(t, http.StatusCreated, code, "set-aside work never consumes the limit (urgent %d)", i)
	}
	// The fourth ready one is refused, and the answer breaks the rest down exactly.
	resp = postJSON(t, base+"/tasks", map[string]any{"title": "one more", "created_by": "Orchestrator", "assigned_to": "Dev A"})
	require.Equal(t, http.StatusConflict, resp.StatusCode)
	out := readBody(t, resp)
	assert.Equal(t, "assignee_overloaded", out["code"])
	assert.EqualValues(t, 3, out["waiting"], "waiting is the ready count")
	bd := out["breakdown"].(map[string]any)
	want := map[string]float64{"ready": 3, "scheduled": 1, "backlog": 2, "parked": 2, "blocked": 1, "waiting": 1, "in_progress": 0, "review": 0, "goal_held": 0}
	for k, v := range want {
		assert.EqualValues(t, v, bd[k], "breakdown %s", k)
	}
	msg := out["error"].(string)
	assert.Contains(t, msg, "Dev A has 3 ready (the limit is 3).")
	assert.Contains(t, msg, "Not counted: 1 scheduled, 2 backlog, 2 parked, 1 blocked on dependencies, 1 waiting on a registered wait.")
	assert.Contains(t, msg, "--force")
}
