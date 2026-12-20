package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28338: per-team goals_remind_min setting (default 30, custom value, 0 = only on goal changes, bounds enforced).
func TestBoardSettingsGoalsRemindMinDefaultCustomAndZero(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()

	// Fresh board defaults to 30 minutes.
	got, err := s.GetBoardSettings(ctx, "team")
	require.NoError(t, err)
	assert.Equal(t, DefaultGoalsRemindMin, got.GoalsRemindMin)
	assert.Equal(t, 30, got.GoalsRemindMin)
	assert.Equal(t, 30, s.GoalsRemindMin(ctx, "team"))

	// Custom positive value persists.
	fifteen := 15
	updated, err := s.UpdateBoardSettings(ctx, "team", BoardSettingsUpdate{GoalsRemindMin: &fifteen})
	require.NoError(t, err)
	assert.Equal(t, 15, updated.GoalsRemindMin)
	assert.Equal(t, 15, s.GoalsRemindMin(ctx, "team"))

	// Explicit 0 ("only on goal changes") persists and does NOT fall back to default 30.
	zero := 0
	updated, err = s.UpdateBoardSettings(ctx, "team", BoardSettingsUpdate{GoalsRemindMin: &zero})
	require.NoError(t, err)
	assert.Equal(t, 0, updated.GoalsRemindMin)
	assert.Equal(t, 0, s.GoalsRemindMin(ctx, "team"))

	// Out-of-range values are rejected.
	neg := -1
	_, err = s.UpdateBoardSettings(ctx, "team", BoardSettingsUpdate{GoalsRemindMin: &neg})
	require.Error(t, err)
	tooHigh := MaxGoalsRemindMin + 1
	_, err = s.UpdateBoardSettings(ctx, "team", BoardSettingsUpdate{GoalsRemindMin: &tooHigh})
	require.Error(t, err)
	assert.Equal(t, 0, s.GoalsRemindMin(ctx, "team"), "failed updates leave stored value intact")
}

// Task #28338: GoalPage returns goals_remind_min and a goals_digest that stays stable across routine
// task transitions (even though seq bumps for UI rollups), and changes immediately on goal add/close/reopen.
func TestGoalPageReturnsGoalsRemindMinAndStableDigestAcrossTaskChanges(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()

	g1, err := s.CreateGoal(ctx, "team", GoalInput{Title: "Ship fast", DoneWhen: "Tests green", State: GoalActive, CreatedBy: "Operator"})
	require.NoError(t, err)

	p1, err := s.GoalPage(ctx, "team", GoalListQuery{States: []string{GoalActive, GoalBlocked}, Limit: 9})
	require.NoError(t, err)
	require.NotNil(t, p1.GoalsRemindMin)
	assert.Equal(t, 30, *p1.GoalsRemindMin)
	require.NotEmpty(t, p1.GoalsDigest)

	// Task linked to g1 and transitioning status bumps Seq for UI rollups, NOT GoalsDigest.
	task, err := s.CreateTask(ctx, "team", "Do work", "details", "medium", "Operator")
	require.NoError(t, err)
	require.NoError(t, s.SetTaskGoal(ctx, "team", task.ID, &g1.ID))
	done := "done"
	_, err = s.CompleteTask(ctx, "team", task.ID, "Operator", &done)
	require.NoError(t, err)

	p2, err := s.GoalPage(ctx, "team", GoalListQuery{States: []string{GoalActive, GoalBlocked}, Limit: 9})
	require.NoError(t, err)
	assert.Greater(t, p2.Seq, p1.Seq, "seq still moves on task transitions for UI rollups")
	assert.Equal(t, p1.GoalsDigest, p2.GoalsDigest, "goals_digest stays unchanged when only tasks move")

	// Updating goals_remind_min to 0 is reflected in GoalPage.
	zero := 0
	_, err = s.UpdateBoardSettings(ctx, "team", BoardSettingsUpdate{GoalsRemindMin: &zero})
	require.NoError(t, err)
	pZero, err := s.GoalPage(ctx, "team", GoalListQuery{States: []string{GoalActive, GoalBlocked}, Limit: 9})
	require.NoError(t, err)
	require.NotNil(t, pZero.GoalsRemindMin)
	assert.Equal(t, 0, *pZero.GoalsRemindMin)

	// Adding a second open goal changes GoalsDigest.
	g2, err := s.CreateGoal(ctx, "team", GoalInput{Title: "Cut noise", DoneWhen: "Quiet reads", State: GoalActive, CreatedBy: "Operator"})
	require.NoError(t, err)
	p3, err := s.GoalPage(ctx, "team", GoalListQuery{States: []string{GoalActive, GoalBlocked}, Limit: 9})
	require.NoError(t, err)
	assert.NotEqual(t, p2.GoalsDigest, p3.GoalsDigest, "adding an open goal changes goals_digest")

	// Closing g2 changes GoalsDigest back.
	_, _, err = s.CloseGoal(ctx, "team", g2.ID, "shipped", GoalDone)
	require.NoError(t, err)
	p4, err := s.GoalPage(ctx, "team", GoalListQuery{States: []string{GoalActive, GoalBlocked}, Limit: 9})
	require.NoError(t, err)
	assert.Equal(t, p2.GoalsDigest, p4.GoalsDigest, "closing g2 changes goals_digest")

	// Reopening g2 changes GoalsDigest again.
	_, err = s.UpdateGoal(ctx, "team", g2.ID, GoalUpdate{State: gp(GoalActive)})
	require.NoError(t, err)
	p5, err := s.GoalPage(ctx, "team", GoalListQuery{States: []string{GoalActive, GoalBlocked}, Limit: 9})
	require.NoError(t, err)
	assert.Equal(t, p3.GoalsDigest, p5.GoalsDigest, "reopening g2 changes goals_digest")
}
