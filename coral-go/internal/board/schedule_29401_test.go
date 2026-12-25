package board

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29401: a task whose start time has not come is never offered to a bare claim, counts as scheduled (not ready) against the assignee's limit, and is claimable by number.
func TestATaskForLaterIsNotOfferedAndCountsAsScheduled(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	later, err := s.CreateTask(ctx, "team", "later", "", "critical", "Op", "Dev")
	require.NoError(t, err)
	now, err := s.CreateTask(ctx, "team", "now", "", "low", "Op", "Dev")
	require.NoError(t, err)
	require.NoError(t, s.SetTaskSchedule(ctx, "team", later.ID, time.Now().Add(time.Hour), time.Time{}))

	got, err := s.GetTask(ctx, "team", later.ID)
	require.NoError(t, err)
	assert.True(t, got.NotYet(time.Now()))
	assert.True(t, got.Quiet(time.Now()), "nobody is told or nudged about it")
	assert.False(t, got.NotYet(time.Now().Add(2*time.Hour)))
	assert.Equal(t, now.ID, s.NextPendingTaskForSubscriber(ctx, "team", "Dev").ID, "the critical task for later is skipped")

	owned, err := s.OwnedOpenTasks(ctx, "team")
	require.NoError(t, err)
	var b LoadBreakdown
	for _, o := range owned {
		b.Add(o)
	}
	assert.Equal(t, 1, b.Ready)
	assert.Equal(t, 1, b.Scheduled, "a task for later is scheduled, not ready")

	claimed, err := s.ClaimTask(ctx, "team", "Dev")
	require.NoError(t, err)
	assert.Equal(t, now.ID, claimed.ID, "a bare claim skips it")

	_, err = s.ReleaseTask(ctx, "team", claimed.ID, true)
	require.NoError(t, err)
	byNumber, err := s.ClaimTask(ctx, "team", "Dev", later.ID)
	require.NoError(t, err)
	assert.Equal(t, later.ID, byNumber.ID, "asking for it by number is deliberate")
}

func TestValidateSchedule(t *testing.T) {
	now := time.Now()
	assert.NoError(t, ValidateSchedule(time.Time{}, time.Time{}, now))
	assert.NoError(t, ValidateSchedule(now.Add(time.Hour), now.Add(2*time.Hour), now))
	assert.ErrorIs(t, ValidateSchedule(now.Add(-time.Hour), time.Time{}, now), ErrBadSchedule)
	assert.ErrorIs(t, ValidateSchedule(now.Add(2*time.Hour), now.Add(time.Hour), now), ErrBadSchedule, "a deadline before the start")
}
