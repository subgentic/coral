package board

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Only ready work consumes the assignment limit (task #29399, coral-hub #378794): an agent holding backlog, parked, scheduled, dependency-blocked and registered-wait tasks is not "overloaded" for an urgent one,
// and the breakdown says exactly what each of its tasks is.
func TestAgentLoadCountsOnlyReadyTasksAndBreaksTheRestDown(t *testing.T) {
	s, err := newPreparedStore(filepath.Join(t.TempDir(), "b.db"))
	require.NoError(t, err)
	defer s.Close()
	ctx := context.Background()
	for _, n := range []string{"Dev A", "Dev B"} {
		_, err := s.Subscribe(ctx, "team", n, "Developer", "claude-"+n, nil, "all")
		require.NoError(t, err)
	}
	mk := func(title string) *Task {
		tk, err := s.CreateTask(ctx, "team", title, "", "medium", "Orchestrator", "Dev A")
		require.NoError(t, err)
		return tk
	}
	mk("ready 1")
	mk("ready 2")
	backlog := mk("backlog")
	_, err = s.SetBacklog(ctx, "team", backlog.ID)
	require.NoError(t, err)
	parked := mk("parked")
	_, err = s.ParkTask(ctx, "team", parked.ID, "waiting on the Operator", time.Time{})
	require.NoError(t, err)
	scheduled := mk("scheduled")
	_, err = s.ParkTask(ctx, "team", scheduled.ID, "starts after the window", time.Now().Add(6*time.Hour))
	require.NoError(t, err)
	waiting := mk("registered wait")
	_, err = s.SetTaskWaitOn(ctx, "team", waiting.ID, TaskWaitOn{Condition: "CI on main", Reason: "red", Owner: "Dev A", SetBy: "Dev A"})
	require.NoError(t, err)
	dep, err := s.CreateTask(ctx, "team", "dependency", "", "medium", "Orchestrator", "Dev B")
	require.NoError(t, err)
	_, err = s.CreateTaskWithOpts(ctx, "team", "blocked", "", "medium", "Orchestrator", &CreateTaskOpts{BlockedBy: []TaskDep{{TaskID: dep.ID}}}, "Dev A")
	require.NoError(t, err)
	active := mk("active")
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'in_progress' WHERE id = ?`, active.ID)
	require.NoError(t, err)
	review := mk("in review")
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'review_pending' WHERE id = ?`, review.ID)
	require.NoError(t, err)

	loads, err := s.AgentLoads(ctx, "team")
	require.NoError(t, err)
	var a, b AgentLoad
	for _, l := range loads {
		switch l.Name {
		case "Dev A":
			a = l
		case "Dev B":
			b = l
		}
	}
	assert.Equal(t, LoadBreakdown{Ready: 2, Scheduled: 1, Backlog: 1, Parked: 1, Blocked: 1, Waiting: 1, InProgress: 1, Review: 1}, a.Breakdown, "each task is in exactly one bucket")
	assert.Equal(t, 2, a.Waiting, "only the two ready tasks count against the limit")
	assert.Equal(t, 9, a.Breakdown.Total())
	assert.Equal(t, 1, b.Waiting, "an agent's one ready task is counted as before")

	// Finishing the dependency unblocks the task: it becomes ready work and counts.
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'pending' WHERE title = 'blocked'`)
	require.NoError(t, err)
	loads, _ = s.AgentLoads(ctx, "team")
	for _, l := range loads {
		if l.Name == "Dev A" {
			assert.Equal(t, 3, l.Waiting)
			assert.Equal(t, 0, l.Breakdown.Blocked)
		}
	}
}
