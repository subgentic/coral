package board

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #23898: a Proposed goal is the Operator's backlog. Its tasks can be added and assigned and are held until the goal starts.

type backlogRig struct {
	t    *testing.T
	s    *Store
	ctx  context.Context
	goal *Goal
}

func newBacklogRig(t *testing.T) *backlogRig {
	s := testStore(t)
	ctx := context.Background()
	for _, who := range []string{"Dev", "QA"} {
		_, err := s.Subscribe(ctx, "team", who, who, "", nil, "")
		require.NoError(t, err)
	}
	g, err := s.CreateGoal(ctx, "team", GoalInput{Title: "Later", State: GoalProposed, CreatedBy: "Operator"})
	require.NoError(t, err)
	return &backlogRig{t: t, s: s, ctx: ctx, goal: g}
}

func (r *backlogRig) task(title, assignee string) *Task {
	r.t.Helper()
	tk, err := r.s.CreateTaskWithOpts(r.ctx, "team", title, "", "medium", "Operator", &CreateTaskOpts{GoalID: &r.goal.ID}, assignee)
	require.NoError(r.t, err)
	return tk
}

func (r *backlogRig) state(st string) (*Goal, error) {
	return r.s.UpdateGoal(r.ctx, "team", r.goal.ID, GoalUpdate{State: &st})
}

func TestATaskOnABacklogGoalIsHeld(t *testing.T) {
	r := newBacklogRig(t)
	held := r.task("held", "Dev")
	free := r.task("pool", "")
	assert.True(t, held.GoalHeld)
	assert.True(t, free.GoalHeld)

	// A bare claim skips it, for its assignee and for the pool.
	for _, who := range []string{"Dev", "QA"} {
		got, err := r.s.ClaimTask(r.ctx, "team", who)
		require.NoError(t, err)
		assert.Nil(t, got, "%s claimed a held task", who)
		assert.Nil(t, r.s.NextPendingTaskForSubscriber(r.ctx, "team", who))
	}
	// By number it is refused with the sentence.
	_, err := r.s.ClaimTask(r.ctx, "team", "Dev", held.ID)
	assert.EqualError(t, err, fmt.Sprintf("task #%d is held: goal #%d is in the backlog; it starts when the Operator starts the goal", held.ID, r.goal.ID))

	// It is nobody's current task, no open work a health check reads, and no load on its assignee.
	current, err := r.s.CurrentTasks(r.ctx)
	require.NoError(t, err)
	assert.Empty(t, current)
	open, err := r.s.ListOpenTaskStates(r.ctx, "team")
	require.NoError(t, err)
	assert.Empty(t, open)
	loads, err := r.s.AgentLoads(r.ctx, "team")
	require.NoError(t, err)
	for _, l := range loads {
		assert.Zero(t, l.Waiting, l.Name)
	}
	unowned, err := r.s.UnownedOpenTasks(r.ctx, "team", time.Now().Add(time.Hour))
	require.NoError(t, err)
	assert.Empty(t, unowned)
	// The task list still has it.
	all, err := r.s.ListTasks(r.ctx, "team")
	require.NoError(t, err)
	require.Len(t, all, 2)
	assert.True(t, all[0].GoalHeld)
}

func TestStartingABacklogGoalReleasesItsAssignedTasksOnceInTaskOrder(t *testing.T) {
	r := newBacklogRig(t)
	first := r.task("first", "QA")
	r.task("nobody", "")
	second := r.task("second", "Dev")

	g, err := r.state(GoalActive)
	require.NoError(t, err)
	assert.Equal(t, []ReleasedTask{{TaskID: first.ID, Assignee: "QA"}, {TaskID: second.ID, Assignee: "Dev"}}, g.Released)
	g, err = r.state(GoalActive)
	require.NoError(t, err)
	assert.Empty(t, g.Released, "a second start releases nothing")

	got, err := r.s.ClaimTask(r.ctx, "team", "Dev")
	require.NoError(t, err)
	require.NotNil(t, got)
	assert.Equal(t, second.ID, got.ID)
	assert.False(t, got.GoalHeld)
}

func TestABacklogGoalHoldsNoWorkUnderWay(t *testing.T) {
	r := newBacklogRig(t)
	one := r.task("one", "Dev")
	_, err := r.state(GoalActive)
	require.NoError(t, err)
	_, err = r.s.ClaimTask(r.ctx, "team", "Dev", one.ID)
	require.NoError(t, err)

	_, err = r.state(GoalProposed)
	require.ErrorIs(t, err, ErrGoalWorkUnderWay)
	assert.Contains(t, err.Error(), fmt.Sprintf("#%d is in progress with Dev", one.ID))
	still, err := r.s.GetGoal(r.ctx, "team", r.goal.ID)
	require.NoError(t, err)
	assert.Equal(t, GoalActive, still.State)

	// Nor does a task being worked on join a backlog goal.
	other, err := r.s.CreateGoal(r.ctx, "team", GoalInput{Title: "Even later", State: GoalProposed})
	require.NoError(t, err)
	assert.ErrorIs(t, r.s.SetTaskGoal(r.ctx, "team", one.ID, &other.ID), ErrGoalTaskUnderWay)

	// Put back in the queue, the goal may go to the backlog again.
	_, err = r.s.ReleaseTask(r.ctx, "team", one.ID, true)
	require.NoError(t, err)
	_, err = r.state(GoalProposed)
	require.NoError(t, err)
	back, err := r.s.GetTask(r.ctx, "team", one.ID)
	require.NoError(t, err)
	assert.True(t, back.GoalHeld)
}

func TestClosingABacklogGoalLeavesItsTasksInTheTaskBacklog(t *testing.T) {
	r := newBacklogRig(t)
	one := r.task("one", "Dev")
	_, _, err := r.s.CloseGoal(r.ctx, "team", r.goal.ID, "not doing it", GoalDropped)
	require.NoError(t, err)
	got, err := r.s.GetTask(r.ctx, "team", one.ID)
	require.NoError(t, err)
	assert.False(t, got.GoalHeld)
	assert.True(t, got.InBacklog(), "parked as backlog, not handed to the next bare claim")
	claimed, err := r.s.ClaimTask(r.ctx, "team", "Dev")
	require.NoError(t, err)
	assert.Nil(t, claimed)
}

func TestASearchCanLeaveTheBacklogOut(t *testing.T) {
	r := newBacklogRig(t)
	q := WorkQuery{Board: "team", Text: "Later", Sources: []string{"goals"}, Limit: 10}
	hits, _, err := r.s.SearchWork(r.ctx, q)
	require.NoError(t, err)
	assert.Len(t, hits, 1)
	q.HideBacklog = true
	hits, _, err = r.s.SearchWork(r.ctx, q)
	require.NoError(t, err)
	assert.Empty(t, hits)
}
