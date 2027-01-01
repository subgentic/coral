package board

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #21685: the task an agent is on is the one in progress, else the oldest queued one; a finished or reassigned task moves it; boards do not mix.
func TestCurrentTasksIsTheInProgressTaskElseTheOldestQueued(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	for _, b := range []string{"alpha", "beta"} {
		_, err := s.Subscribe(ctx, b, "Dev", "Dev", "", nil, "")
		require.NoError(t, err)
	}
	cur := func() map[string]CurrentTask {
		m, err := s.CurrentTasks(ctx)
		require.NoError(t, err)
		return m
	}
	assert.Empty(t, cur(), "no task, nobody is on one")

	first, err := s.CreateTask(ctx, "alpha", "queued first", "", "medium", "Dev", "Dev")
	require.NoError(t, err)
	second, err := s.CreateTask(ctx, "alpha", "queued second", "", "medium", "Dev", "Dev")
	require.NoError(t, err)
	got := cur()[CurrentTaskKey("alpha", "dev")] // the assignee is matched without case
	assert.Equal(t, CurrentTask{ID: first.ID, Title: "queued first", Status: "pending", QueuedCount: 2}, got, "the oldest queued task (#30712: and that two are queued)")

	_, err = s.ClaimTask(ctx, "alpha", "Dev", second.ID)
	require.NoError(t, err)
	got = cur()[CurrentTaskKey("alpha", "Dev")]
	assert.Equal(t, CurrentTask{ID: second.ID, Title: "queued second", Status: "in_progress"}, got, "in progress beats an older queued task")

	_, err = s.CompleteTask(ctx, "alpha", second.ID, "Dev", nil)
	require.NoError(t, err)
	assert.Equal(t, first.ID, cur()[CurrentTaskKey("alpha", "Dev")].ID, "a finished task moves the agent to the next queued one")

	_, err = s.ReassignTask(ctx, "alpha", first.ID, "Someone Else")
	require.NoError(t, err)
	_, onIt := cur()[CurrentTaskKey("alpha", "Dev")]
	assert.False(t, onIt, "a reassigned task is no longer this agent's")
	assert.Equal(t, first.ID, cur()[CurrentTaskKey("alpha", "Someone Else")].ID)
	_, onBeta := cur()[CurrentTaskKey("beta", "Someone Else")]
	assert.False(t, onBeta, "a task on one board is not on another")
}

// #22048: a backlog task (task add --later) is not what its assignee is on: a bare claim never offers it, so the sidebar shows no task line and no "queued" for it.
func TestCurrentTasksSkipsTheBacklog(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	_, err := s.Subscribe(ctx, "alpha", "Dev", "Dev", "", nil, "")
	require.NoError(t, err)
	later, err := s.CreateTask(ctx, "alpha", "for later", "", "medium", "Dev", "Dev")
	require.NoError(t, err)
	_, err = s.SetBacklog(ctx, "alpha", later.ID)
	require.NoError(t, err)
	m, err := s.CurrentTasks(ctx)
	require.NoError(t, err)
	_, on := m[CurrentTaskKey("alpha", "Dev")]
	assert.False(t, on, "a backlog-only agent is on no task")

	next, err := s.CreateTask(ctx, "alpha", "do now", "", "medium", "Dev", "Dev")
	require.NoError(t, err)
	m, err = s.CurrentTasks(ctx)
	require.NoError(t, err)
	assert.Equal(t, next.ID, m[CurrentTaskKey("alpha", "Dev")].ID, "the queued task the agent will claim, not the older backlog one")
}

// #22112: an agent with one task in progress is on that task's goal; with two in progress it is on no single goal, and none is named (no guessing which).
func TestCurrentTaskNamesNoGoalWhenTwoTasksAreInProgress(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	_, err := s.Subscribe(ctx, "team", "Dev", "Dev", "", nil, "")
	require.NoError(t, err)
	goalA, goalB := newGoal(t, s, "team", "Ship the beta"), newGoal(t, s, "team", "Fix the build")
	a, err := s.CreateTask(ctx, "team", "task a", "", "medium", "Dev", "Dev")
	require.NoError(t, err)
	b, err := s.CreateTask(ctx, "team", "task b", "", "medium", "Dev", "Dev")
	require.NoError(t, err)
	require.NoError(t, s.SetTaskGoal(ctx, "team", a.ID, &goalA.ID))
	require.NoError(t, s.SetTaskGoal(ctx, "team", b.ID, &goalB.ID))
	cur := func() CurrentTask {
		m, err := s.CurrentTasks(ctx)
		require.NoError(t, err)
		return m[CurrentTaskKey("team", "Dev")]
	}

	_, err = s.ClaimTask(ctx, "team", "Dev", a.ID)
	require.NoError(t, err)
	got := cur()
	assert.Equal(t, CurrentTask{ID: a.ID, Title: "task a", Status: "in_progress", GoalID: goalA.ID, GoalTitle: "Ship the beta"}, got, "one claimed task: its goal is named")

	// a second claim is refused while the first is held, so the second state is made directly (as a claim from before that rule, or by an Operator reassign, leaves it)
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'in_progress', claimed_at = ? WHERE id = ? AND board_id = 'team'`, "2999-01-01T00:00:00Z", b.ID)
	require.NoError(t, err)
	got = cur()
	assert.Equal(t, CurrentTask{ID: b.ID, Title: "task b", Status: "in_progress"}, got, "two claimed tasks: the newest is the task, and no goal is named")
	raw, err := json.Marshal(got)
	require.NoError(t, err)
	assert.NotContains(t, string(raw), "goal_id")
	assert.NotContains(t, string(raw), "goal_title")

	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'completed' WHERE id = ? AND board_id = 'team'`, b.ID)
	require.NoError(t, err)
	assert.Equal(t, goalA.ID, cur().GoalID, "back to one claimed task: its goal is named again")
}

// #30712: a queued task says what it waits on, so the sidebar can show it on hover: the unfinished prerequisites (at most five), a start time still ahead, and how many tasks are queued. Each is absent when it does not apply.
func TestCurrentTasksSaysWhatAQueuedTaskWaitsOn(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	_, err := s.Subscribe(ctx, "alpha", "Dev", "Dev", "", nil, "")
	require.NoError(t, err)
	cur := func() CurrentTask {
		m, err := s.CurrentTasks(ctx)
		require.NoError(t, err)
		return m[CurrentTaskKey("alpha", "Dev")]
	}
	task, err := s.CreateTask(ctx, "alpha", "queued", "", "medium", "Dev", "Dev")
	require.NoError(t, err)
	got := cur()
	assert.Zero(t, got.QueuedCount, "one queued task: no count")
	assert.Empty(t, got.BlockedBy)
	assert.Empty(t, got.StartAfter)

	// start_after: shown while it is ahead, gone once it has passed.
	future := time.Now().Add(2 * time.Hour)
	require.NoError(t, s.SetTaskSchedule(ctx, "alpha", task.ID, future, time.Time{}))
	assert.NotEmpty(t, cur().StartAfter, "a start time still ahead is told")
	require.NoError(t, s.SetTaskSchedule(ctx, "alpha", task.ID, time.Now().Add(-time.Hour), time.Time{}))
	assert.Empty(t, cur().StartAfter, "a start time that has passed is not told")

	// blocked_by: the unfinished prerequisites only, capped, and a finished one is left out.
	var ups []*Task
	for i := 0; i < 7; i++ {
		u, err := s.CreateTask(ctx, "alpha", "upstream", "", "medium", "Someone")
		require.NoError(t, err)
		ups = append(ups, u)
		_, err = s.db.ExecContext(ctx, `INSERT INTO task_dependencies (task_id, blocked_by_task_id, blocked_by_board_id) VALUES (?, ?, ?)`, task.ID, u.ID, "alpha")
		require.NoError(t, err)
	}
	_, err = s.db.ExecContext(ctx, `UPDATE board_tasks SET status = 'completed' WHERE id = ?`, ups[0].ID)
	require.NoError(t, err)
	got = cur()
	require.Len(t, got.BlockedBy, CurrentBlockedByCap, "capped at five")
	assert.Equal(t, TaskRef{ID: ups[1].ID, Title: "upstream"}, got.BlockedBy[0], "the finished prerequisite is not listed")

	// queued_count: the second pending task makes it two.
	_, err = s.CreateTask(ctx, "alpha", "queued too", "", "medium", "Dev", "Dev")
	require.NoError(t, err)
	assert.Equal(t, 2, cur().QueuedCount)
	b, err := json.Marshal(cur())
	require.NoError(t, err)
	assert.Contains(t, string(b), `"queued_count":2`)
	assert.Contains(t, string(b), `"blocked_by":[{"id":`)

	// an in-progress task carries none of it (a claim is refused while prerequisites are open, so they are cleared first).
	_, err = s.db.ExecContext(ctx, `DELETE FROM task_dependencies WHERE task_id = ?`, task.ID)
	require.NoError(t, err)
	_, err = s.ClaimTask(ctx, "alpha", "Dev", task.ID)
	require.NoError(t, err)
	got = cur()
	assert.Equal(t, "in_progress", got.Status)
	assert.Empty(t, got.BlockedBy)
	assert.Zero(t, got.QueuedCount)
}
