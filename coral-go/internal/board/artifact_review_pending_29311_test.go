package board

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29311: the files that wait for review, across boards, oldest sent first, bounded.
func TestPendingReviewRowsAreTheFilesThatStillWait(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	rows, more, err := s.PendingReviewRows(ctx, 10)
	require.NoError(t, err)
	assert.Empty(t, rows)
	assert.False(t, more)

	require.NoError(t, s.SetArtifactTags(ctx, "alpha", evHex(1), []string{"for review"}))
	require.NoError(t, s.SetArtifactTags(ctx, "beta", evHex(2), []string{"internal", "for review"}))
	require.NoError(t, s.SetArtifactTags(ctx, "beta", evHex(3), []string{"internal"})) // not for review
	rows, more, err = s.PendingReviewRows(ctx, 10)
	require.NoError(t, err)
	require.Len(t, rows, 2)
	assert.False(t, more)
	assert.Equal(t, "alpha", rows[0].Board, "oldest sent first")
	assert.Equal(t, evHex(1), rows[0].Hex)
	assert.NotEmpty(t, rows[0].At)
	assert.Equal(t, "beta", rows[1].Board)

	_, _, err = s.DecideArtifactReview(ctx, "alpha", evHex(1), ReviewApproved, time.Now())
	require.NoError(t, err)
	rows, _, err = s.PendingReviewRows(ctx, 10)
	require.NoError(t, err)
	require.Len(t, rows, 1, "a decided file no longer waits")
	assert.Equal(t, evHex(2), rows[0].Hex)

	require.NoError(t, s.SetArtifactTags(ctx, "gamma", evHex(4), []string{"for review"}))
	_, _, err = s.DecideArtifactReview(ctx, "gamma", evHex(4), ReviewChangesRequested, time.Now())
	require.NoError(t, err)
	rows, _, err = s.PendingReviewRows(ctx, 10)
	require.NoError(t, err)
	require.Len(t, rows, 1, "a file sent back for changes waits on the agent, not on the Operator")
	assert.Equal(t, evHex(2), rows[0].Hex)

	_, _, err = s.IgnoreArtifactReview(ctx, "beta", evHex(2), true)
	require.NoError(t, err)
	rows, _, err = s.PendingReviewRows(ctx, 10)
	require.NoError(t, err)
	assert.Empty(t, rows, "an ignored file no longer waits")
}

func TestPendingReviewRowsStopAtTheLimitAndSayThereAreMore(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	for i := 1; i <= 4; i++ {
		require.NoError(t, s.SetArtifactTags(ctx, "alpha", evHex(i), []string{"for review"}))
	}
	rows, more, err := s.PendingReviewRows(ctx, 3)
	require.NoError(t, err)
	assert.Len(t, rows, 3)
	assert.True(t, more)
	rows, more, err = s.PendingReviewRows(ctx, 4)
	require.NoError(t, err)
	assert.Len(t, rows, 4)
	assert.False(t, more)
}

func TestAFileSentAgainForANewRoundHasANewSentTime(t *testing.T) {
	s := testStore(t)
	ctx := context.Background()
	t0 := time.Date(2026, 12, 25, 1, 2, 3, 0, time.UTC)
	_, _, err := s.StartArtifactReview(ctx, "alpha", evHex(1), t0)
	require.NoError(t, err)
	first, _, err := s.PendingReviewRows(ctx, 10)
	require.NoError(t, err)
	require.Len(t, first, 1)
	_, _, err = s.DecideArtifactReview(ctx, "alpha", evHex(1), ReviewDenied, t0.Add(time.Minute))
	require.NoError(t, err)
	_, _, err = s.StartArtifactReview(ctx, "alpha", evHex(1), t0.Add(time.Hour))
	require.NoError(t, err)
	second, _, err := s.PendingReviewRows(ctx, 10)
	require.NoError(t, err)
	require.Len(t, second, 1)
	assert.NotEqual(t, first[0].At, second[0].At)
}
