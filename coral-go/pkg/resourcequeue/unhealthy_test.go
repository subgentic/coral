package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24198: a box whose run failed before its command started gets no new pool claim for 15 minutes; only the holder may say so.
func TestAnUnhealthyBoxGetsNoNewPoolClaimAndOnlyItsHolderMarksIt(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now})
	require.NoError(t, err)
	for _, k := range []string{"a", "b"} {
		require.NoError(t, q.Define(Resource{Key: k, Slots: 1, Where: WhereRemote, Facts: map[string]string{RunnerFact: "yes"}}))
	}
	require.NoError(t, q.Define(Resource{Key: "pool", Members: []string{"a", "b"}}))

	r, err := q.Claim("pool", Claimant{Agent: "x", Via: "hook"})
	require.NoError(t, err)
	require.True(t, r.Granted)
	first := r.Entry.Member
	_, err = q.MarkUnhealthy("pool", "stranger", time.Hour)
	assert.ErrorIs(t, err, ErrNotHolder, "only the holder of the box may close it")
	m, err := q.MarkUnhealthy("pool", "x", time.Hour)
	require.NoError(t, err)
	assert.Equal(t, first, m)
	assert.WithinDuration(t, c.t.Add(MaxUnhealthy), q.UnhealthyUntil(first), time.Second, "the longest is 15 minutes, whatever the caller asked")
	require.NoError(t, q.Release("pool", "x"))

	r, err = q.Claim("pool", Claimant{Agent: "y", Via: "hook"})
	require.NoError(t, err)
	require.True(t, r.Granted)
	assert.NotEqual(t, first, r.Entry.Member, "the pool gives the other box")
	r2, err := q.Claim("pool", Claimant{Agent: "z", Via: "hook"})
	require.NoError(t, err)
	assert.False(t, r2.Granted, "the closed box is not given: z waits in the pool's line")

	c.t = c.t.Add(MaxUnhealthy + time.Second)
	assert.True(t, q.UnhealthyUntil(first).IsZero(), "open again after 15 minutes")
}
