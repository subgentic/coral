package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #23711: a task's page lists its follow-ups on the team Tasks list's rows, which show each one's goal and when it changed, so the follow-up a task is read with carries both.
func TestFollowUpCarriesItsGoalAndUpdateTime(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	g := newGoal(t, s, "alpha", "Ship it").ID
	parent, err := s.CreateTaskWithOpts(ctx, "alpha", "Parent", "", "medium", "Orch", &CreateTaskOpts{}, "Dev")
	require.NoError(t, err)
	_, err = s.CreateTaskWithOpts(ctx, "alpha", "With a goal", "", "medium", "Orch", &CreateTaskOpts{GoalID: &g, Workflow: TaskWorkflow{ParentTaskID: parent.ID}}, "Dev")
	require.NoError(t, err)
	_, err = s.CreateTaskWithOpts(ctx, "alpha", "No goal", "", "medium", "Orch", &CreateTaskOpts{Workflow: TaskWorkflow{ParentTaskID: parent.ID}}, "Dev")
	require.NoError(t, err)
	got, err := s.FollowUps(ctx, "alpha", parent.ID)
	require.NoError(t, err)
	require.Len(t, got, 2)
	require.NotNil(t, got[0].GoalID)
	assert.Equal(t, g, *got[0].GoalID)
	assert.Nil(t, got[1].GoalID, "a follow-up with no goal says none")
	for _, f := range got {
		assert.NotEmpty(t, f.UpdatedAt, "follow-up %d has its update time", f.ID)
	}
}
