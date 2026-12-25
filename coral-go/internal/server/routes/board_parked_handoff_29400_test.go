package routes

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29400 (coral-hub #378794): a parked task keeps its status and owner, so the list must say it is parked beside the task that is really active; and giving work to an agent that already has an active
// task says so, with the way to hand over. Urgent work can be assigned and claimed while the parked task keeps its owner, and the parked one resumes with that owner.
func TestParkedTaskListsAsParkedBesideTheActiveOneAndKeepsItsOwner(t *testing.T) {
	server, handler := setupBoardTestServer(t)
	registerTaskPlanner(t, handler, "team", "Orchestrator")
	base := server.URL + "/api/board/team"
	for _, n := range []string{"Dev A", "Dev B"} {
		postJSON(t, base+"/subscribe", map[string]string{"subscriber_id": n, "job_title": "Developer", "session_name": "claude-" + strings.ReplaceAll(n, " ", "-")}).Body.Close()
	}
	ctx := t.Context()
	add := func(who, title string) (int64, map[string]any) {
		resp := postJSON(t, base+"/tasks", map[string]any{"title": title, "created_by": "Orchestrator", "assigned_to": who})
		require.Equal(t, http.StatusCreated, resp.StatusCode)
		out := readBody(t, resp)
		return int64(out["id"].(float64)), out
	}
	listed := func() map[int64]map[string]any {
		resp, err := http.Get(base + "/tasks")
		require.NoError(t, err)
		defer resp.Body.Close()
		var page struct {
			Tasks []map[string]any `json:"tasks"`
		}
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&page))
		out := map[int64]map[string]any{}
		for _, tk := range page.Tasks {
			out[int64(tk["id"].(float64))] = tk
		}
		return out
	}

	// Dev A is on #first; assigning another task to it says so and how to hand over; an idle agent gets no such note.
	first, out := add("Dev A", "first")
	assert.Empty(t, out["warning"], "nothing is in hand yet")
	_, err := handler.bs.ClaimTask(ctx, "team", "Dev A")
	require.NoError(t, err)
	_, out = add("Dev B", "for the idle one")
	assert.Empty(t, out["warning"], "an idle assignee has no conflict")
	_, out = add("Dev A", "behind the first")
	note, _ := out["warning"].(string)
	assert.Contains(t, note, "Dev A is on #"+itoa(first))
	assert.Contains(t, note, "coral-board task release "+itoa(first)+" --keep")
	assert.Contains(t, note, "coral-board task park "+itoa(first))

	// The Orchestrator parks #first: the slot is free, so urgent work is assigned with no note, and claimed.
	_, err = handler.bs.ParkTask(ctx, "team", first, "waiting on the Operator", time.Time{})
	require.NoError(t, err)
	urgent, out := add("Dev A", "urgent")
	assert.Empty(t, out["warning"], "a parked task is not in hand")
	got, err := handler.bs.ClaimTask(ctx, "team", "Dev A", urgent)
	require.NoError(t, err)
	require.NotNil(t, got)
	assert.Equal(t, urgent, got.ID, "the urgent task is claimed while the parked one keeps its owner")

	// (b) The list shows the parked task as parked with its owner and status kept, and the new one as the active one.
	rows := listed()
	assert.Equal(t, true, rows[first]["parked"])
	assert.Equal(t, "in_progress", rows[first]["status"], "status is kept underneath")
	assert.Equal(t, "Dev A", rows[first]["assigned_to"], "ownership is kept")
	assert.Equal(t, "in_progress", rows[urgent]["status"])
	assert.Nil(t, rows[urgent]["parked"], "the active task is not parked")

	// (c) Resuming it: with the slot held it goes back to pending and is still Dev A's; once free it is claimed again by the same owner.
	_, err = handler.bs.UnparkTask(ctx, "team", first)
	require.NoError(t, err)
	rows = listed()
	assert.Nil(t, rows[first]["parked"])
	assert.Equal(t, "pending", rows[first]["status"], "the owner is on the urgent task: this one waits its turn")
	assert.Equal(t, "Dev A", rows[first]["assigned_to"])
	done := "done"
	_, err = handler.bs.CompleteTask(ctx, "team", urgent, "Dev A", &done)
	require.NoError(t, err)
	got, err = handler.bs.ClaimTask(ctx, "team", "Dev A", first)
	require.NoError(t, err)
	require.NotNil(t, got)
	assert.Equal(t, first, got.ID)
	require.NotNil(t, got.AssignedTo)
	assert.Equal(t, "Dev A", *got.AssignedTo, "the same owner took it up again")
}
