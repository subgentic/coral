package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #26490: the refusal of a second claim names the step that frees the slot (task release <id> --keep), not task wait-on, which leaves the task in progress and the slot held.
func TestSlotRefusalNamesReleaseKeepAndAWaitDoesNotFreeTheSlot(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	_, err := s.Subscribe(ctx, "team", "Worker", "Developer", "claude-w", nil, "all")
	require.NoError(t, err)
	first, err := s.CreateTask(ctx, "team", "First", "", "medium", "lead", "Worker")
	require.NoError(t, err)
	second, err := s.CreateTask(ctx, "team", "Second", "", "high", "lead", "Worker")
	require.NoError(t, err)
	_, err = s.ClaimTask(ctx, "team", "Worker", first.ID)
	require.NoError(t, err)

	_, err = s.ClaimTask(ctx, "team", "Worker", second.ID)
	require.Error(t, err)
	msg := err.Error()
	assert.Contains(t, msg, "task release "+itoa64(first.ID)+" --keep", "the fix that works is named, with the open task's number")
	assert.NotContains(t, msg, "use task wait-on", "the old advice sent people to a wait, which leaves the slot held")
	assert.Contains(t, msg, "wait-on does not free the slot")
	assert.Contains(t, msg, "complete your current task before claiming a new one")

	// The named step does free the slot: the first goes back to pending, still the worker's, and the second can be claimed.
	_, err = s.ReleaseTask(ctx, "team", first.ID, true)
	require.NoError(t, err)
	got, err := s.ClaimTask(ctx, "team", "Worker", second.ID)
	require.NoError(t, err)
	assert.Equal(t, second.ID, got.ID)
	back, err := s.GetTask(ctx, "team", first.ID)
	require.NoError(t, err)
	assert.Equal(t, "pending", back.Status)
	require.NotNil(t, back.AssignedTo)
	assert.Equal(t, "Worker", *back.AssignedTo, "released with --keep: still the worker's")
}
